/**
 * Workflow run sweeper (support platform §4.6, durable-wait recovery). A run
 * is durable only at wait boundaries, which leaves two stranding modes with
 * no recovery path otherwise: a process crash mid-run leaves a row stuck in
 * state 'running' forever, holding the customer_facing exclusive lock on its
 * conversation; and if the queue was down when a wait was scheduled, or its job
 * was lost, a 'waiting' row has no timer and never resumes. This module scans
 * for both and reconciles them, plus a third pass (abandoned-journey
 * auto-close) below; workflow-sweep-queue runs it on a repeating timer.
 */
import {
  db,
  and,
  eq,
  gt,
  lt,
  asc,
  sql,
  isNull,
  workflowRuns,
  workflows,
  conversations,
  conversationMessages,
  principal,
  user,
  type WorkflowRun,
  type Workflow,
} from '@/lib/server/db'
import type { ConversationId } from '@quackback/ids'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { Actor } from '@/lib/server/policy/types'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { realEmail } from '@/lib/shared/anonymous-email'
import { mapWithConcurrency } from '@/lib/server/utils'
import { logger } from '@/lib/server/logger'
import { kvGetOrCreate } from '@/lib/server/kv/pg-kv'
import { activeRatingResumes } from './workflow-rating-queue'
import { captureArrivingRating } from './workflow-rating'
import { recoverJobRun } from './workflow-recovery'
import { checkpoint, noReminderHold, settleRunning } from './workflow-checkpoint'
import { sweepSilences, type SilenceCounts } from './workflow-silence-sweep'
import { pinnedRunValues } from './workflow-values'
import { logRunEvent } from './workflow-run-events'
import { setConversationStatus } from '@/lib/server/domains/conversation/conversation.service'
import { resolveReplyRecipient } from '@/lib/server/domains/conversation/conversation.recipient'
import { getWorkflowAbandonedAutoCloseSettings } from '@/lib/server/domains/settings/settings.workflows'
import {
  getWorkflowWaitJob,
  removeWorkflowWaitJob,
  scheduleWorkflowResume,
  workflowWaitJobId,
  readCursor,
  type WaitCursor,
} from './workflow-wait-queue'
import { DEFAULT_BREACH_LEAD_MINUTES } from './workflow.schemas'
import { warningLeadMinutes } from './workflow-sla-warning'
import { dispatchSlaApproachingBreach, dispatchSlaBreached } from '@/lib/server/events/dispatch'
import {
  claimSlaTimerTriggerMarker,
  sweepApproachingSlaBreaches,
  sweepSlaBreachTriggers,
} from '@/lib/server/domains/sla/sla.sweep'
import {
  claimTicketSlaTimerTriggerMarker,
  sweepApproachingTicketSlaBreaches,
  sweepTicketSlaBreachTriggers,
} from '@/lib/server/domains/sla/ticket-sla.sweep'

const log = logger.child({ component: 'workflow-sweep' })

/** A 'running' row older than this is presumed crashed rather than merely
 *  slow: every action in a run resolves in well under this window. */
const STALE_RUNNING_MS = 15 * 60 * 1000

/** Cap on rows handled per sweep pass, so a large backlog is worked down over
 *  successive ticks instead of one tick scanning everything. */
const SWEEP_BATCH_SIZE = 200

/** When a parked run's timer fires (or fired): the park moment — waitStartedAt,
 *  or started_at for a legacy cursor that never recorded one — plus the wait
 *  itself. Shared basis for both sweep passes. */
function waitFireTimeMs(run: Pick<WorkflowRun, 'startedAt'>, cursor: Partial<WaitCursor>): number {
  const parkedAtMs = cursor.waitStartedAt
    ? new Date(cursor.waitStartedAt).getTime()
    : run.startedAt.getTime()
  return parkedAtMs + (cursor.waitSeconds ?? 0) * 1000
}

/**
 * Settle every 'running' run that has sat past the stale threshold: a crash
 * between claiming the run and its first settle leaves it there, holding the
 * customer_facing exclusive lock forever. Settling to 'interrupted' releases
 * the lock so a fresh run can start on the conversation. Each settle is
 * guarded on state='running', so a run that finishes normally between the
 * select and this update is left alone (no double event, no clobbering a
 * legitimate outcome).
 *
 * Staleness is measured from the run's last known activity, not started_at
 * alone: started_at is set once at insert and never advances, so a run that
 * parked at a long wait and then resumed is briefly 'running' again with an
 * ancient started_at — legitimately mid-actions, not crashed. The activity
 * basis is the latest of started_at, the wait's scheduled fire time, and the
 * cursor's resumedAt (stamped by the claim itself, which covers a timer that
 * fired far later than scheduled). The started_at filter in SQL stays as a
 * cheap prefilter; the per-row basis check then skips runs whose latest
 * activity is recent. A legacy cursor without any of these falls back to
 * started_at alone. Returns how many were settled.
 */
export async function sweepStaleRunningRuns(now: Date): Promise<number> {
  const threshold = new Date(now.getTime() - STALE_RUNNING_MS)
  const candidates = await db
    .select()
    .from(workflowRuns)
    .where(
      and(
        eq(workflowRuns.state, 'running'),
        lt(workflowRuns.startedAt, threshold),
        noReminderHold(),
        // After an outage the sweep may run before the lease reaper. Only
        // terminal or missing jobs have abandoned their recoverable action.
        sql`NOT EXISTS (
        SELECT 1 FROM job_queue j
        WHERE j.id = (${workflowRuns.cursor} #>> '{checkpoint,jobId}')::bigint
          AND j.status IN ('pending', 'running')
      )`
      )
    )
    .orderBy(asc(workflowRuns.startedAt))
    .limit(SWEEP_BATCH_SIZE)

  let swept = 0
  for (const run of candidates) {
    const cursor = readCursor(run)
    const resumedAtMs = cursor.resumedAt ? new Date(cursor.resumedAt).getTime() : 0
    const basis = Math.max(run.startedAt.getTime(), waitFireTimeMs(run, cursor), resumedAtMs)
    if (now.getTime() - basis <= STALE_RUNNING_MS) continue // active recently, still live

    // After the last lease expires no retry remains to report an in-flight
    // action. Keep its outcome alongside the cleanup event before the
    // checkpoint disappears. A new claim or a completed run wins the race.
    const settled = await db.transaction(async (tx) => {
      const ended = await settleRunning(run, { state: 'interrupted', endedAt: now }, tx)
      if (!ended) return false
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'swept_stale', tx)
      const action = checkpoint(run)?.inFlight
      if (action) {
        await logRunEvent(
          run.id,
          run.workflowId,
          run.subjectPrincipalId,
          `action_outcome_unknown:${action}`,
          tx
        )
      }
      return true
    })
    if (settled) swept++
  }
  return swept
}

/**
 * Reschedule every overdue 'waiting' run whose durable timer has gone missing.
 * Only runs whose wait has already elapsed are examined: a healthy parked run
 * needs no attention before its fire time, and checking every parked run's job
 * each tick would both waste a queue lookup per run per tick and let a large
 * parked population starve real orphans out of the batch cap. An orphan whose
 * wait is not yet due is simply caught on the first tick after it becomes due,
 * so a resume is late by at most one sweep interval.
 *
 * For each due run, the job key the engine would have scheduled under is
 * reconstructed (workflowWaitJobId from the cursor's waitSeq; nullish for a
 * legacy run keys by run id alone) and looked up. A live job means the timer
 * just hasn't been processed yet — skip. A missing job gets a fresh timer for
 * whatever remains of the wait (zero for one already elapsed), and the cursor
 * is refreshed to what was actually scheduled so the next tick finds the new
 * job under its exact key — a legacy run converges to the sequence-keyed id
 * after one reschedule — and the fire-time basis reflects the reschedule
 * rather than the original park. Returns how many were rescheduled.
 */
export async function sweepOrphanedWaitingRuns(now: Date): Promise<number> {
  const due = sql`coalesce((${workflowRuns.cursor}->>'waitStartedAt')::timestamptz, ${workflowRuns.startedAt}) + make_interval(secs => coalesce((${workflowRuns.cursor}->>'waitSeconds')::numeric, 0)) <= ${now.toISOString()}::timestamptz`
  // A non-timer park (Phase C: an interactive block's 'input' wait, slice
  // C-1; a let_assistant_answer's 'assistant' wait, slice C-6) schedules NO
  // BullMQ timer — it resumes on an external signal (the customer's
  // structured reply, or assistant.handed_off / conversation close via
  // event-trigger.ts), not a clock. Its cursor's waitSeconds is always 0, so
  // the `due` expression above would otherwise mark it due immediately after
  // park and this pass would try to "reschedule" a timer for a wait that was
  // never supposed to have one. Checked as a positive "is this a timer wait"
  // filter (rather than excluding each non-timer kind by name) so a future
  // non-timer waitKind is excluded automatically instead of silently falling
  // through this filter until someone remembers to add it here too.
  const isTimerWait = sql`coalesce(${workflowRuns.cursor}->>'waitKind', 'timer') = 'timer'`
  const candidates = await db
    .select()
    .from(workflowRuns)
    .where(and(eq(workflowRuns.state, 'waiting'), due, isTimerWait, noReminderHold()))
    .orderBy(asc(workflowRuns.startedAt))
    .limit(SWEEP_BATCH_SIZE)

  let rescheduled = 0
  for (const run of candidates) {
    const cursor = readCursor(run)
    const waitKey = workflowWaitJobId(run.id, cursor.waitSeq)
    const job = await getWorkflowWaitJob(waitKey)
    if (job && !job.terminal) continue

    const remainingSeconds = Math.max(0, waitFireTimeMs(run, cursor) - now.getTime()) / 1000
    const waitSeq = cursor.waitSeq ?? 1
    const refreshed: WaitCursor = {
      waitKind: 'timer',
      resumeNodeId: cursor.resumeNodeId ?? null,
      // The steps this run already finished, so the resume cannot repeat
      // them. A legacy cursor without a history stays without one.
      ...(Array.isArray(cursor.visitedNodeIds) ? { visitedNodeIds: cursor.visitedNodeIds } : {}),
      waitSeconds: remainingSeconds,
      waitSeq,
      waitStartedAt: now.toISOString(),
      // This is the same wait. A public reply may already be queued for dispatch.
      ...(cursor.silenceReplies !== undefined ? { silenceReplies: cursor.silenceReplies } : {}),
      ...(cursor.reminderReview ? { reminderReview: cursor.reminderReview } : {}),
      ...pinnedRunValues(cursor),
    }
    // Lock this exact park before making a replacement job visible. A
    // worker may already have advanced to the next wait on the same run.
    const repaired = await db.transaction(async (tx) => {
      const [parked] = await tx
        .update(workflowRuns)
        .set({ cursor: refreshed as unknown as Record<string, unknown> })
        .where(
          and(
            eq(workflowRuns.id, run.id),
            eq(workflowRuns.state, 'waiting'),
            eq(workflowRuns.cursor, run.cursor)
          )
        )
        .returning({ id: workflowRuns.id })
      if (!parked) return false

      // A retained terminal row still occupies the dedupe key.
      if (job) await removeWorkflowWaitJob(waitKey, tx)
      await scheduleWorkflowResume(run.id, remainingSeconds, waitSeq, tx)
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'swept_rescheduled', tx)
      return true
    })
    if (repaired) rescheduled++
  }
  return rescheduled
}

/** The bounded authority this sweep's own close acts with — just enough to
 *  see the conversation (CONVERSATION_VIEW, which the writer's visibility
 *  check asks of a service principal), pass setConversationStatus's
 *  canActAsAgent gate (CONVERSATION_REPLY) and perform the status change
 *  itself. Deliberately narrower than the run engine's own workflowActor
 *  (workflow.engine.ts): this pass only ever closes a conversation, never
 *  anything else. */
export const SWEEP_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  PERMISSIONS.CONVERSATION_VIEW,
  PERMISSIONS.CONVERSATION_REPLY,
  PERMISSIONS.CONVERSATION_SET_STATUS,
])

function sweepActor(): Actor {
  return boundedServiceActor(SWEEP_PERMISSIONS)
}

/** True when the conversation has at least one non-deleted VISITOR message —
 *  a customer who engaged, even if they later stopped answering the
 *  interactive block, is "never engaged" only in the sense of not answering
 *  this one prompt; the thread itself is live and stays open for a human.
 *  Only a conversation with zero visitor messages at all (the interactive
 *  block was the very first thing sent, e.g. a front-door triage bot, and
 *  nobody ever replied) counts as abandoned. */
async function hasVisitorMessage(conversationId: ConversationId): Promise<boolean> {
  const [row] = await db
    .select({ one: sql`1` })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'visitor'),
        isNull(conversationMessages.deletedAt)
      )
    )
    .limit(1)
  return Boolean(row)
}

/** True when the conversation's visitor has a real (non-synthetic) email on
 *  file, checked with the same precedence conversation replies route by
 *  (resolveReplyRecipient): an identified visitor's own account email wins;
 *  otherwise a contact email captured on the principal; otherwise the
 *  conversation's own captured `visitorEmail` (set by a pre-chat form or an
 *  email-collecting block). realEmail() is the final sanitization pass so
 *  an anonymous visitor's synthetic placeholder address never counts as
 *  "captured". */
async function hasCapturedEmail(conversationId: ConversationId): Promise<boolean> {
  const [row] = await db
    .select({
      visitorEmail: conversations.visitorEmail,
      principalType: principal.type,
      contactEmail: principal.contactEmail,
      userEmail: user.email,
    })
    .from(conversations)
    .innerJoin(principal, eq(principal.id, conversations.visitorPrincipalId))
    .leftJoin(user, eq(user.id, principal.userId))
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!row) return false
  const email = resolveReplyRecipient(
    { type: row.principalType, email: row.userEmail },
    row.contactEmail,
    row.visitorEmail
  )
  return realEmail(email) !== null
}

/**
 * The close half of abandoned-journey auto-close, run once per expired input
 * wait after its run has already been settled (see sweepExpiredInputWaits).
 * Closes the conversation via the standard setConversationStatus seam, acting
 * as a bounded service actor, but only when NEITHER escape hatch applies:
 * a conversation with any visitor message is engaged (a human should still
 * see it), and — when `keepIfEmailCaptured` — a conversation with a captured
 * contact email is left open for follow-up. An already-closed conversation is
 * left alone (no redundant write, no duplicate 'Conversation ended' notice).
 */
async function closeIfAbandoned(
  conversationId: ConversationId,
  keepIfEmailCaptured: boolean
): Promise<void> {
  const [convo] = await db
    .select({ status: conversations.status })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!convo || convo.status === 'closed') return
  if (await hasVisitorMessage(conversationId)) return
  if (keepIfEmailCaptured && (await hasCapturedEmail(conversationId))) return
  await setConversationStatus(conversationId, 'closed', sweepActor(), undefined, 'auto_closed')
}

/** Expiry applies to unanswered questions. Accepted scores already have
 * their own resume job. Also collect broken receipts when auto-close is off.
 * Page past live jobs so a paused queue cannot hide another expired wait. */
async function expiredInputCandidates(now: Date) {
  const candidates: WorkflowRun[] = []
  let after: WorkflowRun['id'] | undefined
  while (candidates.length < SWEEP_BATCH_SIZE) {
    const page: WorkflowRun[] = await db
      .select()
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.state, 'waiting'),
          sql`${workflowRuns.cursor}->>'waitKind' = 'input'`,
          sql`(${workflowRuns.cursor}->>'ratingOnFile' IS NOT NULL OR
          (${workflowRuns.cursor}->>'expiresAt')::timestamptz <= ${now.toISOString()}::timestamptz)`,
          after ? gt(workflowRuns.id, after) : undefined
        )
      )
      .orderBy(asc(workflowRuns.id))
      .limit(SWEEP_BATCH_SIZE)
    const active = await activeRatingResumes(page)
    for (const run of page) {
      if (!active.has(run.id)) candidates.push(run)
      if (candidates.length === SWEEP_BATCH_SIZE) break
    }
    if (page.length < SWEEP_BATCH_SIZE) break
    after = page[page.length - 1]!.id
  }
  return candidates
}

/**
 * Abandoned-journey auto-close (support platform, abandoned-journey
 * auto-close spec): sweep every 'waiting' run parked at an interactive
 * block's input wait (workflow-wait-queue.ts's InputWaitCursor) whose stamped
 * `expiresAt` has passed. An accepted rating is never abandonment. Check
 * its exact job even when auto-close is off, leaving pending and running
 * jobs alone. A missing or terminal job interrupts with a reason and never
 * closes the chat.
 *
 * Two steps per unanswered expired run, in this order:
 *
 *  1. Guarded settle to 'interrupted' (guarded on state='waiting', mirroring
 *     sweepStaleRunningRuns's guard on 'running' — the analogous race: a
 *     customer's reply or a teammate/close interrupt landing between the
 *     select and this update must win, so the guarded update simply no-ops
 *     for the loser instead of clobbering it). Logs 'swept_expired'.
 *  2. The close decision (closeIfAbandoned) — ONLY reached once the settle
 *     above actually took effect, and only after it committed.
 *
 * This ordering matters for loop-safety: closeIfAbandoned's close raises a
 * conversation.status_changed event (dispatched asynchronously off this
 * call, via the workflow-dispatch queue — see event-trigger.ts's module
 * doc), which on a close normally resumes a parked assistant-wait or
 * interrupts every other waiting run on the conversation. By the time that
 * event is actually processed, THIS run is already 'interrupted' (step 1
 * committed first, synchronously, before the close is even issued) — so
 * event-trigger.ts's findWaitingCustomerFacingRun finds nothing to resume or
 * re-interrupt on this run. No circularity: the just-expired run cannot be
 * "closed back into" by its own sweep.
 *
 * `keepIfEmailCaptured` is read once per sweep tick (not stamped per-run at
 * park time, unlike `enabled`/`waitMinutes` — see the engine's stamping doc)
 * so a workspace that flips it mid-flight has every run in this tick decided
 * by the current value, not whatever was configured when each one parked.
 */
export async function sweepExpiredInputWaits(now: Date): Promise<number> {
  const candidates = await expiredInputCandidates(now)
  if (candidates.length === 0) return 0

  const { keepIfEmailCaptured } = await getWorkflowAbandonedAutoCloseSettings()

  let swept = 0
  for (const run of candidates) {
    const expired = await db.transaction(async (tx) => {
      const exactWait = and(
        eq(workflowRuns.id, run.id),
        eq(workflowRuns.state, 'waiting'),
        eq(workflowRuns.cursor, run.cursor)
      )
      const cursor = readCursor(run)
      let reason = cursor.ratingOnFile != null ? 'rating_job_unavailable' : 'swept_expired'
      if (cursor.blockKind === 'csat' && cursor.ratingOnFile == null && run.conversationId) {
        // Lock run, then conversation, just as at park. A visitor may have
        // saved their score while dispatch was stopped or this scan ran.
        const [locked] = await tx.select().from(workflowRuns).where(exactWait).for('update')
        if (!locked) return null
        const picked = await captureArrivingRating(tx, locked, run.conversationId, 'expiry')
        if (typeof picked !== 'string') return null
        if (picked === 'late') reason = 'rating_after_deadline'
      }
      const [row] = await tx
        .update(workflowRuns)
        .set({ state: 'interrupted', endedAt: now })
        .where(exactWait)
        .returning()
      if (!row) return null
      await logRunEvent(row.id, row.workflowId, row.subjectPrincipalId, reason, tx)
      return reason
    })
    if (!expired) continue
    swept++

    if (run.conversationId && expired === 'swept_expired') {
      await closeIfAbandoned(run.conversationId, keepIfEmailCaptured)
    }
  }
  return swept
}

/** Expired `let_assistant_answer` parks resume down the escalated edge. */
export async function sweepExpiredAssistantWaits(now: Date, job?: ClaimedJob): Promise<number> {
  // A sweep can resume many waits. If it died mid-escalation the claimed
  // run is already 'running', so the usual wait scan cannot find it.
  if (job && job.attempts > 1) {
    const unfinished = await db
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(
        and(
          eq(workflowRuns.state, 'running'),
          sql`${workflowRuns.cursor} #>> '{checkpoint,jobId}' = ${job.id}`
        )
      )
    for (const run of unfinished) await recoverJobRun(job, run.id)
  }
  const isExpiredAssistantWait = and(
    eq(workflowRuns.state, 'waiting'),
    sql`coalesce(${workflowRuns.cursor}->>'waitKind', 'timer') = 'assistant'`,
    sql`(${workflowRuns.cursor}->>'expiresAt') IS NOT NULL`,
    sql`(${workflowRuns.cursor}->>'expiresAt')::timestamptz <= ${now.toISOString()}::timestamptz`
  )
  const candidates = await db
    .select()
    .from(workflowRuns)
    .where(isExpiredAssistantWait)
    .orderBy(asc(workflowRuns.startedAt))
    .limit(SWEEP_BATCH_SIZE)
  if (candidates.length === 0) return 0

  const { resumeWorkflowRun } = await import('./workflow.engine')
  let swept = 0
  for (const run of candidates) {
    const resumed = await resumeWorkflowRun(run.id, {
      assistantOutcome: 'escalated',
      expectedWaitSeq: readCursor(run).waitSeq,
      timerJob: job,
      claimEvent: 'swept_assistant_expired',
    })
    if (resumed) swept++
  }
  return swept
}

// ---------------------------------------------------------------------------
// Upper bound on concurrent SLA event dispatches in each pass.
const SWEEP_DISPATCH_CONCURRENCY = 8

export async function sweepUnresponsiveConversations(now: Date): Promise<number> {
  return (await sweepSilences(now)).queued
}

// ---------------------------------------------------------------------------
// SLA clocks share one public event. Claim each marker only after
// enqueue. The dispatch worker schedules later workflow warnings.
// ---------------------------------------------------------------------------

/** The live workflows subscribed to `triggerType`, or `[]` when none. */
async function liveWorkflowsForTrigger(triggerType: string): Promise<Workflow[]> {
  return db
    .select()
    .from(workflows)
    .where(
      and(
        eq(workflows.triggerType, triggerType),
        eq(workflows.status, 'live'),
        isNull(workflows.deletedAt)
      )
    )
}

/** Keep the public event at the widest lead, with the usual 15-minute floor. */
async function resolveBreachLeadMinutes(): Promise<number> {
  const approachingWorkflows = await liveWorkflowsForTrigger('sla.approaching_breach')
  return Math.max(DEFAULT_BREACH_LEAD_MINUTES, ...approachingWorkflows.map(warningLeadMinutes))
}

/** The kv key holding when this workspace's breach trigger started firing
 *  for every clock (see slaBreachEventsSince). */
export const SLA_BREACH_EVENTS_SINCE_KEY = 'sla:breach-events-since'

/** Ten years: kv rows always expire, and this one must outlive upgrades. If it
 *  ever does expire, the next tick restarts it at that tick, which only skips
 *  breaches older than one sweep interval, already fired by then. */
const SLA_BREACH_EVENTS_SINCE_TTL_SECONDS = 10 * 365 * 24 * 60 * 60

/**
 * The time before which a breached clock never fires `sla.breached`: the
 * first tick this build ran in the workspace, recorded once.
 *
 * Builds before it fired the breach trigger only where a live workflow
 * listened, so in every other workspace no clock carries the fire-once
 * marker. Without this, the first tick after the upgrade would fire (and
 * email the assignee or the whole assigned team for) every open clock that
 * breached in the last SLA_BREACH_TRIGGER_LOOKBACK_MS at once: breaches the
 * team can already see in the inbox. From the first tick on, every breach
 * fires as it happens. Stored per workspace, so a workspace that wakes up
 * later (or a self-hosted install that upgrades later) starts at its own
 * first tick.
 */
export async function slaBreachEventsSince(now: Date): Promise<Date> {
  const since = await kvGetOrCreate<string>(
    SLA_BREACH_EVENTS_SINCE_KEY,
    now.toISOString(),
    SLA_BREACH_EVENTS_SINCE_TTL_SECONDS
  )
  return new Date(since)
}

/**
 * Scan + dispatch both SLA timer triggers on every tick, whether or not any
 * workflow listens: the events also drive the SLA warning/breach emails and
 * the `sla.approaching_breach` / `sla.breached` webhooks. Each clock fires
 * each event once (the fire-once marker below), and one event fans out to
 * every consumer, so a workflow using the trigger never causes a second one.
 * `sla.approaching_breach` scans at the widest lead or the default,
 * whichever is longer. This preserves the public notification time.
 * `sla.breached` has no configurable lead, and looks back only
 * SLA_BREACH_TRIGGER_LOOKBACK_MS (sla.sweep.ts), and never before
 * slaBreachEventsSince. Both scans ride the
 * conversations_sla_unsettled_idx / tickets_sla_unsettled_idx partial
 * indexes, the same candidate set the per-minute reporting sweep reads.
 * Each trigger scans TWO axes per tick, sharing the same lead resolution:
 * the conversation clocks (sla.sweep.ts) and
 * the ticket-anchored TTR clock (ticket-sla.sweep.ts). A scanned ticket
 * candidate dispatches the same synthetic event shape as a conversation one,
 * extended with the ticket identity (`ticketId` + `ticket` ref) and
 * conversationId/conversation pointing at the ticket's linked CUSTOMER
 * conversation — all workflow runs are conversation-context, so a ticket
 * clock's trigger rides the conversation the ticket is anchored to. The
 * ticket scans already skip back-office tickets entirely (no customer
 * conversation to run against; their marker is claimed inline — see
 * ticket-sla.sweep.ts's resolveTicketTriggerTarget), so every candidate
 * reaching here dispatches. Returns the total number of synthetic events
 * fired.
 *
 * CLAIM-AFTER-ENQUEUE: the scans return candidates WITHOUT their fire-once
 * marker claimed. Per candidate, this pass first enqueues the dispatch (a
 * deterministic BullMQ jobId per (trigger, conversation-or-ticket, clock,
 * dueAt) — a sibling tick racing the same candidate enqueues the SAME id and
 * is deduped by the queue), and only claims the marker (CAS) once the
 * enqueue succeeded. An enqueue failure therefore leaves the marker unset
 * and the next tick retries — under the old claim-then-dispatch order that
 * same failure lost the trigger forever, the claimed marker suppressing every
 * later scan. A claim that misses AFTER a successful enqueue only ever means
 * a sibling tick claimed first (harmless: the queue already holds exactly
 * one job) or the clock settled/paused/re-applied meanwhile (the stamp stays
 * truthful: the trigger never fired for that clock state).
 */
export async function sweepSlaTimerTriggers(now: Date): Promise<number> {
  let fired = 0

  const leadMinutes = await resolveBreachLeadMinutes()
  const candidates = await sweepApproachingSlaBreaches(leadMinutes, now)
  await mapWithConcurrency(candidates, SWEEP_DISPATCH_CONCURRENCY, async (c) => {
    const jobId = `timer:sla.approaching_breach:${c.conversationId}:${c.clock}:${c.dueAt}`
    try {
      await dispatchSlaApproachingBreach(jobId, {
        conversationId: c.conversationId,
        conversation: c.conversation,
        clock: c.clock,
        dueAt: c.dueAt,
      })
    } catch (err) {
      // Marker left unclaimed — a later tick re-scans and retries (see the
      // claim-after-enqueue doc above).
      log.error(
        { err, conversationId: c.conversationId, clock: c.clock },
        'sla.approaching_breach dispatch failed; continuing the rest of the batch'
      )
      return
    }
    await claimSlaTimerTriggerMarker(c, 'warning', now)
    fired++
  })

  // Ticket-anchored TTR pass — same lead window, same trigger type; the
  // jobId keys on the TICKET id (not the conversation's) so a ticket-clock
  // dispatch never collides with a conversation-clock one in the queue's
  // dedupe window.
  const ticketCandidates = await sweepApproachingTicketSlaBreaches(leadMinutes, now)
  await mapWithConcurrency(ticketCandidates, SWEEP_DISPATCH_CONCURRENCY, async (c) => {
    const jobId = `timer:sla.approaching_breach:ticket:${c.ticketId}:${c.clock}:${c.dueAt}`
    try {
      await dispatchSlaApproachingBreach(jobId, {
        conversationId: c.conversationId,
        conversation: c.conversation,
        clock: c.clock,
        dueAt: c.dueAt,
        ticketId: c.ticketId,
        ticket: c.ticket,
      })
    } catch (err) {
      log.error(
        { err, ticketId: c.ticketId, clock: c.clock },
        'sla.approaching_breach ticket dispatch failed; continuing the rest of the batch'
      )
      return
    }
    await claimTicketSlaTimerTriggerMarker(c, 'warning', now)
    fired++
  })

  const breachSince = await slaBreachEventsSince(now)
  const breachCandidates = await sweepSlaBreachTriggers(now, breachSince)
  await mapWithConcurrency(breachCandidates, SWEEP_DISPATCH_CONCURRENCY, async (c) => {
    const jobId = `timer:sla.breached:${c.conversationId}:${c.clock}:${c.dueAt}`
    try {
      await dispatchSlaBreached(jobId, {
        conversationId: c.conversationId,
        conversation: c.conversation,
        clock: c.clock,
        dueAt: c.dueAt,
      })
    } catch (err) {
      log.error(
        { err, conversationId: c.conversationId, clock: c.clock },
        'sla.breached dispatch failed; continuing the rest of the batch'
      )
      return
    }
    await claimSlaTimerTriggerMarker(c, 'breach', now)
    fired++
  })

  // Ticket-anchored TTR pass — see the approaching_breach ticket pass above.
  const ticketBreachCandidates = await sweepTicketSlaBreachTriggers(now, undefined, breachSince)
  await mapWithConcurrency(ticketBreachCandidates, SWEEP_DISPATCH_CONCURRENCY, async (c) => {
    const jobId = `timer:sla.breached:ticket:${c.ticketId}:${c.clock}:${c.dueAt}`
    try {
      await dispatchSlaBreached(jobId, {
        conversationId: c.conversationId,
        conversation: c.conversation,
        clock: c.clock,
        dueAt: c.dueAt,
        ticketId: c.ticketId,
        ticket: c.ticket,
      })
    } catch (err) {
      log.error(
        { err, ticketId: c.ticketId, clock: c.clock },
        'sla.breached ticket dispatch failed; continuing the rest of the batch'
      )
      return
    }
    await claimTicketSlaTimerTriggerMarker(c, 'breach', now)
    fired++
  })

  return fired
}

/** Recovery concerns transfers, not runs. Neither may stop the other. */
async function recoverHandoffs() {
  try {
    const { recoverExhaustedHandoffs } = await import('../conversation/assistant-handoff-queue')
    return await recoverExhaustedHandoffs()
  } catch (err) {
    log.error({ err }, 'Handoff recovery failed')
    return 0
  }
}

/**
 * Entry point for the sweep queue's repeating tick: run every pass and log
 * their counts. Any pass over runs or clocks failing is a legitimate error
 * (unlike the per-run guards inside them, which are expected races, not
 * failures) and propagates rather than being swallowed here.
 */
export async function sweepWorkflowRuns(
  now: Date = new Date(),
  job?: ClaimedJob
): Promise<SilenceCounts> {
  const recoveredHandoffs = await recoverHandoffs()
  const staleCount = await sweepStaleRunningRuns(now)
  const rescheduledCount = await sweepOrphanedWaitingRuns(now)
  const expiredCount = await sweepExpiredInputWaits(now)
  const assistantExpiredCount = await sweepExpiredAssistantWaits(now, job)
  const silence = await sweepSilences(now)
  const slaTimerCount = await sweepSlaTimerTriggers(now)
  if (
    staleCount > 0 ||
    rescheduledCount > 0 ||
    expiredCount > 0 ||
    assistantExpiredCount > 0 ||
    silence.queued + silence.deferred + silence.expired > 0 ||
    slaTimerCount > 0 ||
    recoveredHandoffs > 0
  ) {
    log.info(
      {
        staleCount,
        rescheduledCount,
        expiredCount,
        assistantExpiredCount,
        unresponsiveCount: silence.queued,
        silence,
        slaTimerCount,
        recoveredHandoffs,
      },
      'workflow-sweep run complete'
    )
  }
  return silence
}
