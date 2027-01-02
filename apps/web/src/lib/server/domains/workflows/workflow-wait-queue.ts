/**
 * Durable workflow waits (support platform §4.6, Slice 5e). A 'wait' node parks
 * a run; this is the delayed job that resumes it when the timer fires.
 *
 * On the Postgres queue a delayed job is just a row whose `run_at` is the
 * wait's fire time, so a parked run costs one row rather than a live timer, and
 * a process restart cannot lose it. The dedupe key is the run id plus a per-run
 * wait sequence number, so re-scheduling the same wait (after a retry, or by
 * the sweeper) is a no-op while a later wait in the same run gets its own row.
 * The handler re-loads the run and calls `resumeWorkflowRun`, which itself
 * no-ops if a reply or close interrupted the run in the meantime.
 */
import type { EventContext } from '@/lib/server/events/envelope'
import {
  cancelJob,
  enqueueJob,
  findJobByDedupeKey,
  type ClaimedJob,
  type JobSqlExecutor,
} from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { db, eq, workflowRuns, type WorkflowRun, type WorkflowBlockKind } from '@/lib/server/db'
import type { Owners } from './workflow-assignment'
// Statically imported, not deferred: a call-time import inside a job loop would
// execute this module's graph under whichever workspace reached it first. The
// engine imports back into this module, so the two form a cycle — safe because
// neither touches the other at module top level, only inside a function.
import { resumeWorkflowRun } from './workflow.engine'
import { recoverJobRun } from './workflow-recovery'

const log = logger.child({ component: 'workflow-wait-queue' })

/** The logical queue name. Matches the definition in `jobs/definitions.ts`. */
export const WORKFLOW_WAIT_QUEUE = 'workflow-wait'
/** Timers of runs on a ticket with no conversation. An older worker would end
 *  such a run at its wait, so it must not claim or repair one. */
export const TICKET_WAIT_QUEUE = 'workflow-ticket-wait'

/** The kinds of wait a run can park at — a plain timer ('ticket' for a run on
 *  a ticket with no conversation, see TICKET_WAIT_QUEUE), an interactive
 *  block awaiting a structured reply (input), or a `let_assistant_answer` park
 *  (assistant). Exported so call sites that need to name a kind (e.g.
 *  interruptWaitingRuns's excludeWaitKind) stay future-proof against a new
 *  kind being added here, instead of hand-rolling their own narrower literal
 *  union that would silently fail to accept it. */
export type WaitKind = 'timer' | 'ticket' | 'input' | 'assistant'

/** The run cursor's shape while parked at a wait: the node to resume from, how
 *  long it waited, a monotonic per-run sequence number that gives each wait in
 *  a run its own durable-timer job id, and when it parked. Owned here alongside
 *  the job-id keying it drives; the engine writes it, the sweeper reads it.
 *
 * `waitKind` distinguishes a plain timed wait ('timer', the default — omitted
 * on a cursor written before this field existed, which reads the same way)
 * from an interactive block park ('input', see InputWaitCursor below) and a
 * `let_assistant_answer` park ('assistant'). Typed as the full
 * union here (rather than just 'timer') purely so `Partial<InputWaitCursor>`
 * stays assignable wherever code still reads through the base `WaitCursor`
 * shape — every cursor-consuming call site keys off this field before
 * touching the fields that differ between the kinds. */
export interface WaitCursor {
  /** Compare a delayed assignment with the owner before the rule ran. */
  owners?: Owners
  waitKind?: WaitKind
  resumeNodeId: string | null
  waitSeconds: number
  waitSeq: number
  /** Completed steps in the run's pinned graph. Absent on legacy waits. */
  visitedNodeIds?: string[]
  waitStartedAt: string
  /** Public teammate replies visible through waitStartedAt when a
   * customer-facing AI wait began. Older waits use the timestamp alone. */
  teammateRepliesAtWait?: number
  /** When the wait worker claimed the run back to running — merged in at claim
   *  time, not written at park time. The sweeper prefers it over the wait's
   *  scheduled fire time, which under-reports liveness when a timer fires late. */
  resumedAt?: string
  /** Assistant waits (and input waits) expire down the escalated edge. */
  expiresAt?: string | null
  /** Whether workflow messages were translated when the run started, copied
   *  then and carried through every park, so one run never changes it halfway. */
  autoTranslate?: boolean
  /** The opening message can reach dispatch after this run has already parked. */
  fromConversationCreated?: boolean
  /** A rating accepted before its message job ran. Only that message
   * belongs to the earlier question, even after another park. */
  ratingMessageEventId?: string
  /** A visitor message already handled by this run's AI close. */
  assistantConfirmationMessageId?: string
  /** An automated AI handoff must not assign a chat after it closes. */
  fromAssistantHandoff?: boolean
  /** The first assistant wait released by an actual handoff. An automated
   * close or timeout can take the same branch without handing over. */
  resumedHandoff?: { waitStartedAt: string }
  /** Last message, status or handoff event visible to a manual start. Keep the bigint exact in JSON. */
  manualThroughEvent?: string
  onActionFailure?: 'continue'
  /** Original message comparisons. Old waits have no saved answers. */
  messageFacts?: boolean[]
  workflowCause?: Partial<EventContext>
  /** Carry the inactivity count across timers and assistant waits. A
   * confirmed handoff or expiry starts a new turn. */
  silenceReplies?: number
  /** Unversioned counts excluded every service principal, including personal keys. */
  silenceReplyVersion?: 2
  /** Only the immediate steps of an assistant wait resumed by automation. */
  assistantCloseReplies?: number
  /** Current timers unrelated to inactivity are explicit. A timer started
   * on an older worker can need a transcript check before it can resume. */
  reminderReview?: 'unnecessary' | 'held' | 'verify_trigger'
  initialTeamAssignment?: boolean
  /** Assignment revision before a possible handoff. Absent on older runs. */
  teamVersion?: string
}

/**
 * The cursor shape while parked at an interactive conversational block
 * (Phase C, slice C-1) — a customer's structured reply resumes the run, not a
 * timer, so NO BullMQ job is scheduled for one of these (see
 * scheduleWorkflowResume's call sites in workflow.engine.ts and the sweeper's
 * orphan pass, which must exclude waitKind:'input' rows from its due-filter
 * for the same reason: there is no timer to have gone missing).
 * `resumeNodeId` here is the interactive node's OWN id (walkWorkflow resumes
 * AT it, not at a successor — see graph.ts's module doc), unlike a timer
 * wait's resumeNodeId. `waitSeconds`/`waitSeq`/`waitStartedAt` are still
 * written (0 for waitSeconds) so every existing cursor reader that treats
 * WaitCursor as a defensive bag keeps working unchanged. Built via
 * Omit-and-override rather than `extends WaitCursor` — an interface can't
 * narrow an inherited property's type (waitKind 'timer'|'input' -> 'input'),
 * only an intersection type can.
 */
export type InputWaitCursor = Omit<WaitCursor, 'waitKind' | 'resumeNodeId'> & {
  waitKind: 'input'
  resumeNodeId: string
  /** The block message this cursor is waiting on a reply to — the
   *  correlation key event-trigger.ts matches a visitor's blockReply against. */
  blockMessageId: string
  blockKind: WorkflowBlockKind
  /** Baked in at park time so the hot resume path never re-reads the graph. */
  allowTypingInterrupt: boolean
  /** Reserved for the abandoned-journey auto-close (rides the existing
   *  sweeper); written but unconsumed until that ships. */
  expiresAt: string | null
  /** A csat step that did not ask because the closing message already asked
   *  on this close (one ask per close): it waits for this close's rating,
   *  however it arrives, with no block of its own (`blockMessageId` is ''),
   *  then branches as if it had asked. See resumeRunWaitingOnRating. */
  watchesRating?: boolean
  /** The original accepted score for this question. While waiting a queued
   *  job owns the follow-up. Once claimed it guards each immediate action. */
  ratingOnFile?: number
}

/** The superset every readCursor caller reads through: every WaitCursor field
 *  (with `waitKind`'s FULL 'timer'|'input'|'assistant' union, unlike
 *  `Partial<InputWaitCursor>` alone, which narrows it to just 'input') plus
 *  InputWaitCursor's extra input-only fields, still optional. Built via
 *  `Omit<..., keyof WaitCursor>` rather than spelling those four fields out by
 *  hand, so a future field added to InputWaitCursor is picked up here too
 *  without a second edit. */
export type AnyWaitCursor = Partial<WaitCursor> & Partial<Omit<InputWaitCursor, keyof WaitCursor>>

/** Read a run's cursor defensively — the stored jsonb may be the empty default
 *  or an older shape (a run parked before the wait-sequence keying change
 *  carries neither waitSeq nor waitStartedAt; one parked before input waits
 *  existed carries none of InputWaitCursor's extra fields either). Check
 *  `waitKind` before trusting the input-only fields. */
export function readCursor(run: Pick<WorkflowRun, 'cursor'>): AnyWaitCursor {
  return (run.cursor ?? {}) as AnyWaitCursor
}

/** One AI question: the run that asked it and the number of its wait. */
export interface AssistantWait {
  runId: WorkflowRun['id']
  waitSeq: number
}

/** The dedupe key for a given run's Nth wait; exported so the run cursor's
 *  waitSeq is enough to reconstruct the key a scheduled job was written under
 *  (the sweeper reconciles stuck runs against the queue this way). A nullish
 *  waitSeq yields the key keyed by run id alone, for runs parked before waits
 *  were sequence-keyed. */
export function workflowWaitJobId(runId: string, waitSeq: number | null | undefined): string {
  return waitSeq == null ? `workflow-wait:${runId}` : `workflow-wait:${runId}:${waitSeq}`
}

/**
 * Schedule a run to resume after `waitSeconds`. `waitSeq` is the run's per-wait
 * sequence number (from its cursor), so each wait in a run gets a distinct
 * dedupe key instead of colliding with an earlier one. A zero/negative wait
 * resumes on the next pass.
 */
export async function scheduleWorkflowResume(
  runId: string,
  waitSeconds: number,
  waitSeq: number,
  executor?: JobSqlExecutor,
  queue: string = WORKFLOW_WAIT_QUEUE
): Promise<void> {
  const delayMs = Math.max(0, waitSeconds) * 1000
  await enqueueJob({
    executor,
    queue,
    payload: { runId, waitSeq },
    dedupeKey: workflowWaitJobId(runId, waitSeq),
    runAt: new Date(Date.now() + delayMs),
    maxAttempts: 3,
  })
}

/** What the sweeper needs to know about a scheduled wait: does it still exist,
 *  and is it still going to fire? Exported narrowly (rather than the queue
 *  itself) to keep queue internals out of the sweep module. */
export interface WorkflowWaitJobState {
  status: string
  /** True once the job can no longer fire on its own. */
  terminal: boolean
}

/** Look up a scheduled wait by its dedupe key. */
export async function getWorkflowWaitJob(
  dedupeKey: string,
  queue: string = WORKFLOW_WAIT_QUEUE
): Promise<WorkflowWaitJobState | null> {
  const found = await findJobByDedupeKey(queue, dedupeKey)
  if (!found) return null
  return {
    status: found.status,
    terminal: found.status === 'succeeded' || found.status === 'failed',
  }
}

/** Free a dedupe key held by a terminal wait job, so a fresh one can be written. */
export async function removeWorkflowWaitJob(
  dedupeKey: string,
  executor: JobSqlExecutor,
  queue: string = WORKFLOW_WAIT_QUEUE
): Promise<void> {
  await cancelJob(queue, dedupeKey, { executor, terminalOnly: true })
}

/** Resume one parked run. */
export async function runWorkflowWait(job: ClaimedJob): Promise<void> {
  const { runId, waitSeq } = job.payload as { runId?: string; waitSeq?: number }
  if (!runId) {
    log.error({ jobId: job.jobId }, 'workflow-wait job carried no run id')
    return
  }
  const id = runId as WorkflowRun['id']
  if (job.attempts > 1) {
    if (await recoverJobRun(job, id)) return
  }
  // A rating saved before the queues were split can still be pending
  // on workflow-wait. Read the saved score for either queue.
  const [parked] = await db
    .select({ cursor: workflowRuns.cursor })
    .from(workflowRuns)
    .where(eq(workflowRuns.id, id))
  const rating = parked ? readCursor(parked).ratingOnFile : undefined
  await resumeWorkflowRun(id, {
    timerJob: job,
    ...(job.queue === TICKET_WAIT_QUEUE ? { ticketTimer: true } : {}),
    // A pre-sequence job can only belong to a pre-sequence cursor.
    expectedWaitSeq: waitSeq ?? null,
    ...(rating != null ? { blockAnswer: { kind: 'csat' as const, rating } } : {}),
  })
}
