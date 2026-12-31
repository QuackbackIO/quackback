/**
 * A dispatch receipt answers "which rules have started?". This checkpoint
 * answers "which action of this particular run is next?". Keep the selected
 * path only while running. Never re-evaluate it against the run's own writes.
 */
import { randomUUID } from 'node:crypto'
import {
  and,
  db,
  eq,
  sql,
  workflowRuns,
  type Transaction,
  type WorkflowRun,
  type WorkflowRunState,
} from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { WalkResult } from '@/lib/shared/workflows/graph'
import type { Owners } from './workflow-assignment'
import type { WorkflowAction } from './action.executor'

interface Checkpoint {
  jobId: string
  token: string
  statusUpdateId?: string
  statusUpdateIndex?: number | null
  // Status workflow actions are a straight line in the pinned graph.
  plan?: WalkResult
  next: number
  inFlight?: WorkflowAction['type'] | null
  effectsStarted?: boolean
  onlySkips?: boolean
  assistantDeclined?: boolean
  /** Immediate text stays in the rating turn even after its first action.
   * A real wait starts a new checkpoint. */
  ratingFollowUp?: 'first' | 'later' | null
  /** A worker that only tracked the first step may have saved this flag. */
  pendingRatingFollowUp?: boolean
  parkedBlockSkipped?: boolean
}

export function startCheckpoint(jobId?: string, plan?: WalkResult) {
  if (!jobId) return {}
  return { checkpoint: { jobId, token: randomUUID(), plan, next: 0 } satisfies Checkpoint }
}

export function checkpoint(run: WorkflowRun): Checkpoint | undefined {
  return run.cursor.checkpoint as Checkpoint | undefined
}

// The token changes on every checkpoint and takeover. Compare just the
// token for those runs, avoiding a round trip of the entire action plan.
export function runningClaim(run: WorkflowRun) {
  const saved = checkpoint(run)
  return and(
    eq(workflowRuns.id, run.id),
    eq(workflowRuns.state, 'running'),
    saved
      ? sql`${workflowRuns.cursor} #>> '{checkpoint,token}' = ${saved.token}`
      : eq(workflowRuns.cursor, run.cursor)
  )
}

/**
 * Guarded settle: apply `patch` only while this worker still owns the run.
 * Returns null when the update affects zero rows — a concurrent writer
 * (interruptWaitingRuns, another settle) moved the run first and must win over
 * this settle rather than get overwritten. Every transition out of 'running'
 * goes through here, including the sweeper's stale-run settle.
 */
export async function settleRunning(
  run: WorkflowRun,
  patch: { state: WorkflowRunState; endedAt?: Date; cursor?: Record<string, unknown> },
  executor: typeof db | Transaction = db
): Promise<WorkflowRun | null> {
  const [settled] = await executor
    .update(workflowRuns)
    .set({
      ...patch,
      cursor: patch.cursor ?? sql`${workflowRuns.cursor} - 'checkpoint'`,
    })
    .where(runningClaim(run))
    .returning()
  return settled ?? null
}

type Update = Partial<Omit<Checkpoint, 'jobId' | 'token'>> & {
  owners?: Owners
  ratingOnFile?: number
}

async function advance(run: WorkflowRun, update: Update, executor: typeof db | Transaction = db) {
  const previous = checkpoint(run)
  const { owners, ratingOnFile, ...next } = update
  if (!previous && !owners && ratingOnFile == null) return true
  const values = {
    ...(owners ? { owners } : {}),
    ...(ratingOnFile != null ? { ratingOnFile, expiresAt: null } : {}),
  }
  const patch = { ...next, token: randomUUID() }
  const cursor = previous
    ? sql`jsonb_set(${workflowRuns.cursor}, '{checkpoint}',
        (${workflowRuns.cursor}->'checkpoint') || ${JSON.stringify(patch)}::jsonb)`
    : workflowRuns.cursor
  const [saved] = await executor
    .update(workflowRuns)
    .set({
      cursor:
        owners || ratingOnFile != null
          ? sql`${cursor} || ${JSON.stringify(values)}::jsonb`
          : cursor,
    })
    .where(runningClaim(run))
    .returning({ id: workflowRuns.id })
  if (!saved) return false
  run.cursor = {
    ...run.cursor,
    ...values,
    ...(previous ? { checkpoint: { ...previous, ...patch } } : {}),
  }
  return true
}

/** Only retry actions whose effects are atomic with this checkpoint or
 * idempotent. A request in flight cannot safely be assumed to have failed. */
export async function beginAction(run: WorkflowRun, action: WorkflowAction, tx?: Transaction) {
  if (
    checkpoint(run) &&
    ![
      'send_block',
      'add_note',
      'set_field',
      'notify_teammates',
      'convert_to_ticket',
      'add_tag',
      'remove_tag',
      'add_status_incident_update',
      'notify_team',
      'post_to_chat',
    ].includes(action.type)
  ) {
    return advance(run, { inFlight: action.type }, tx)
  }
  return holdsClaim(run, tx)
}

/** Whether this worker's copy of the run still owns it. */
export async function holdsClaim(run: WorkflowRun, executor: typeof db | Transaction = db) {
  const [row] = await executor
    .select({ id: workflowRuns.id })
    .from(workflowRuns)
    .where(runningClaim(run))
    .limit(1)
  return !!row
}

/** A response can fail after commit. Take up this attempt's cursor only if
 * its own token was saved. True when the step itself also finished. */
export async function adoptAttempt(run: WorkflowRun, attempted: WorkflowRun) {
  if (attempted.cursor === run.cursor) return false
  const [current] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  if (!current || checkpoint(current)?.token !== checkpoint(attempted)?.token) return false
  run.cursor = current.cursor
  return !checkpoint(current)?.inFlight
}

export function finishAction(
  run: WorkflowRun,
  index: number,
  result: Update = {},
  tx?: Transaction
) {
  const saved = checkpoint(run)
  const onlySkips = !!result.onlySkips && (saved?.next === 0 || !!saved?.onlySkips)
  return advance(run, { ...result, onlySkips, next: index + 1, inFlight: null }, tx)
}

// A declined handoff or a rating already on file continues without a new job.
export function ratingFollowUpOf(run: WorkflowRun) {
  const saved = checkpoint(run)
  return saved?.ratingFollowUp === undefined && saved?.pendingRatingFollowUp
    ? 'first'
    : (saved?.ratingFollowUp ?? null)
}

export function continuePlan(
  run: WorkflowRun,
  plan: WalkResult,
  ratingFollowUp: Checkpoint['ratingFollowUp'] = null,
  tx?: Transaction,
  ratingOnFile?: number
) {
  return advance(
    run,
    {
      plan,
      ratingOnFile,
      ...(ratingFollowUp || ratingFollowUpOf(run) ? { ratingFollowUp } : {}),
      next: 0,
      assistantDeclined: false,
      parkedBlockSkipped: false,
    },
    tx
  )
}

export function ownsJob(job: Pick<ClaimedJob, 'id' | 'leaseToken'>) {
  return sql`exists (select 1 from job_queue where id = ${job.id} and status = 'running' and lease_token = ${job.leaseToken})`
}

/** A held reminder belongs to the operator even after the worker's job
 * finishes. Neither a redelivery nor a sweep may consume its next step. */
export function noReminderHold() {
  return sql`coalesce(${workflowRuns.cursor}->>'reminderReview','') NOT IN ('held','verify_trigger')`
}

/** Only the new lease of the original job can take over its own unfinished
 * segment. A later wait, a different dispatch or a terminal state wins. */
export async function reclaimCheckpoint(
  job: Pick<ClaimedJob, 'id' | 'leaseToken'>,
  runId: WorkflowRun['id']
) {
  const [run] = await db
    .update(workflowRuns)
    .set({
      cursor: sql`jsonb_set(${workflowRuns.cursor}, '{checkpoint,token}', to_jsonb(${randomUUID()}::text))`,
    })
    .where(
      and(
        eq(workflowRuns.id, runId),
        eq(workflowRuns.state, 'running'),
        noReminderHold(),
        sql`${workflowRuns.cursor} #>> '{checkpoint,jobId}' = ${job.id}`,
        ownsJob(job)
      )
    )
    .returning()
  return run ?? null
}
