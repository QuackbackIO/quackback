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
  lt,
  gt,
  lte,
  asc,
  sql,
  isNull,
  isNotNull,
  inArray,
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
import type { Actor } from '@/lib/server/policy/types'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { realEmail } from '@/lib/shared/anonymous-email'
import { mapWithConcurrency } from '@/lib/server/utils'
import { logger } from '@/lib/server/logger'
import { kvGetOrCreate } from '@/lib/server/kv/pg-kv'
import { settleRunning } from './workflow-checkpoint'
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
import {
  DEFAULT_INACTIVITY_MINUTES,
  DEFAULT_BREACH_LEAD_MINUTES,
  parseInactivityMinutes,
  parseBreachLeadMinutes,
} from './workflow.schemas'
import {
  dispatchConversationCustomerUnresponsive,
  dispatchConversationTeammateUnresponsive,
  dispatchSlaApproachingBreach,
  dispatchSlaBreached,
} from '@/lib/server/events/dispatch'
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

    const settled = await settleRunning(run, { state: 'interrupted', endedAt: now })
    if (!settled) continue // already moved on between the select and this update
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'swept_stale')
    swept++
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
    .where(and(eq(workflowRuns.state, 'waiting'), due, isTimerWait))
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
      // A translating run keeps translating after its wait is rescheduled.
      ...(cursor.autoTranslate ? { autoTranslate: true } : {}),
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

/**
 * Abandoned-journey auto-close (support platform, abandoned-journey
 * auto-close spec): sweep every 'waiting' run parked at an interactive
 * block's input wait (workflow-wait-queue.ts's InputWaitCursor) whose stamped
 * `expiresAt` has passed. `expiresAt` is null unless the workspace enabled
 * the setting at park time (see workflow.engine.ts's applyPlanAndSettle), so
 * this pass naturally examines nothing when the feature is off — no separate
 * enabled-check needed here.
 *
 * Two steps per expired run, in this order:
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
  const isExpiredInputWait = and(
    eq(workflowRuns.state, 'waiting'),
    sql`coalesce(${workflowRuns.cursor}->>'waitKind', 'timer') = 'input'`,
    sql`(${workflowRuns.cursor}->>'expiresAt') IS NOT NULL`,
    sql`(${workflowRuns.cursor}->>'expiresAt')::timestamptz <= ${now.toISOString()}::timestamptz`
  )
  const candidates = await db
    .select()
    .from(workflowRuns)
    .where(isExpiredInputWait)
    .orderBy(asc(workflowRuns.startedAt))
    .limit(SWEEP_BATCH_SIZE)
  if (candidates.length === 0) return 0

  const { keepIfEmailCaptured } = await getWorkflowAbandonedAutoCloseSettings()

  let swept = 0
  for (const run of candidates) {
    const [settled] = await db
      .update(workflowRuns)
      .set({ state: 'interrupted', endedAt: now })
      .where(
        and(
          eq(workflowRuns.id, run.id),
          eq(workflowRuns.state, 'waiting'),
          eq(workflowRuns.cursor, run.cursor)
        )
      )
      .returning()
    if (!settled) continue // raced by a resume/interrupt between the select and here
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'swept_expired')
    swept++

    if (run.conversationId) {
      await closeIfAbandoned(run.conversationId, keepIfEmailCaptured)
    }
  }
  return swept
}

/** Expired `let_assistant_answer` parks resume down the escalated edge. */
export async function sweepExpiredAssistantWaits(now: Date): Promise<number> {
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
    })
    if (!resumed) continue
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'swept_assistant_expired')
    swept++
  }
  return swept
}

// ---------------------------------------------------------------------------
// Timer-driven unresponsive triggers (support platform §4.6):
// conversation.customer_unresponsive / teammate_unresponsive. See
// dispatcher.ts's dispatchWorkflowTrigger `targetWorkflowId` for the dispatch
// half (single pre-selected workflow, not the generic fan-out) and this
// section's own comments for the per-workflow-threshold scan + dedupe design.
// ---------------------------------------------------------------------------

/** Live workflows subscribed to either unresponsive trigger, each scanned
 *  with ITS OWN `inactivityMinutes` (design A: per-workflow scan — see the
 *  module doc below for why, in contrast to the SLA pair's design). */
const UNRESPONSIVE_TRIGGER_TYPES = [
  'conversation.customer_unresponsive',
  'conversation.teammate_unresponsive',
] as const

/** A conversation's relevant silence must have JUST crossed the workflow's
 *  threshold — `threshold <= silence < threshold + slack` — rather than
 *  simply "silence >= threshold", which would otherwise re-fire the same
 *  event id every tick for the life of a long silence. The dedupe itself is
 *  the deterministic BullMQ jobId (see scanUnresponsiveForWorkflow), but that
 *  job's completed record is only retained for a bounded time
 *  (workflow-dispatch-queue.ts's `removeOnComplete: { age: 86400 }`, 24h) —
 *  far shorter than `inactivityMinutes`' 14-day ceiling. Narrowing the scan to
 *  the crossing tick itself means the jobId is only ever (re-)produced once
 *  near the real crossing moment, so it never has to survive a multi-day
 *  retention window for correctness. Set well above the 5-minute cron
 *  interval to tolerate a slow/delayed tick without missing the window
 *  entirely; a sweep outage longer than this DOES miss that one firing
 *  (documented trade-off, same "late by at most one interval" philosophy
 *  sweepOrphanedWaitingRuns already documents above) rather than firing late
 *  and possibly duplicating a since-purged job.
 */
const UNRESPONSIVE_WINDOW_SLACK_MINUTES = 15

const UNRESPONSIVE_BATCH_SIZE = 200

/** How many dispatch calls a sweep pass runs concurrently (mapWithConcurrency's
 *  `limit`). A backlog tick scanning hundreds of candidates at 10-50ms per
 *  dispatch would otherwise serialize into seconds; bounded fan-out keeps a
 *  tick fast without unbounded concurrency against the queue/DB. */
const SWEEP_DISPATCH_CONCURRENCY = 8

function readInactivityMinutes(workflow: Pick<Workflow, 'triggerSettings'>): number {
  return (
    parseInactivityMinutes(workflow.triggerSettings.inactivityMinutes) ?? DEFAULT_INACTIVITY_MINUTES
  )
}

/**
 * Scan for conversations whose relevant silence just crossed `workflow`'s own
 * `inactivityMinutes`, and dispatch one synthetic event per match.
 *
 * teammate_unresponsive candidates: the last customer-facing message was from
 * the visitor (`waitingSince` IS NOT NULL — see conversation.service.ts's
 * three write sites: set on a visitor message when previously null, cleared
 * on any agent/assistant reply), silence measured from that same column (the
 * OLDEST unanswered message in the streak, matching the "customer waiting"
 * semantics `conversation.waiting_minutes` already exposes — see
 * condition.context.ts).
 *
 * customer_unresponsive candidates: the last customer-facing message was from
 * a teammate OR the assistant (`waitingSince` IS NULL, `lastMessageAt` is
 * that reply's own timestamp — both columns are updated in the same
 * transaction as every visitor/agent/assistant message, but NOT by an
 * internal note, see addAgentNote's doc). The EXISTS guard excludes the
 * pathological case of a conversation with zero real messages ever (every
 * known creation path inserts a first message atomically, so this should
 * never actually trim anything — kept as a cheap defensive floor rather than
 * trusting that invariant blindly).
 *
 * Both exclude closed/snoozed conversations (fixed rule, not configurable) —
 * "silence" is a conversations-table concept (waitingSince/lastMessageAt),
 * scanned inline right here rather than through a separate domain, so the
 * exclusion is just another SQL predicate on this same query. Contrast the
 * SLA pair (sla.sweep.ts's sweepApproachingSlaBreaches/sweepSlaBreachTriggers,
 * scanned further below): that scan lives in the SLA domain and deliberately
 * does NOT exclude closed/snoozed — see scanSlaClockCandidates's doc there for
 * why. Two triggers, two different status rules, by design; not something to
 * reconcile by moving code between the two.
 *
 * Dedupe: the BullMQ job id workflow-dispatch-queue.ts keys off `event.id` is
 * built from (triggerType, workflowId, conversationId, the anchor's own ISO
 * timestamp) — "last-relevant-message id or silence-start timestamp" per the
 * design brief, using the latter since `waitingSince`/`lastMessageAt` already
 * pin an exact instant without an extra message-id lookup. That anchor is
 * stable for the entire life of one continuous silence period (it only moves
 * when a NEW message arrives, which flips which trigger type even applies),
 * so repeated ticks over the same still-silent conversation reuse the exact
 * same id and dedupe at the queue — combined with the crossing-window scan
 * above, this fires at most once per continuous silence period per
 * workflow+conversation.
 */
async function scanUnresponsiveForWorkflow(workflow: Workflow, now: Date): Promise<number> {
  const inactivityMinutes = readInactivityMinutes(workflow)
  const thresholdMs = inactivityMinutes * 60_000
  const windowMs = UNRESPONSIVE_WINDOW_SLACK_MINUTES * 60_000
  const earliestAnchor = new Date(now.getTime() - thresholdMs - windowMs)
  const latestAnchor = new Date(now.getTime() - thresholdMs)

  const isTeammateUnresponsive = workflow.triggerType === 'conversation.teammate_unresponsive'
  const anchorColumn = isTeammateUnresponsive
    ? conversations.waitingSince
    : conversations.lastMessageAt

  const rows = await db
    .select({
      id: conversations.id,
      anchor: anchorColumn,
      // Only for the dispatched payload's EventConversationRef (webhook
      // payload parity with every sibling conversation event) — status is
      // always outside ('closed', 'snoozed') per the filter below.
      status: conversations.status,
      channel: conversations.channel,
      priority: conversations.priority,
      assignedTeamId: conversations.assignedTeamId,
    })
    .from(conversations)
    .where(
      and(
        isTeammateUnresponsive
          ? isNotNull(conversations.waitingSince)
          : isNull(conversations.waitingSince),
        sql`${conversations.status} NOT IN ('closed', 'snoozed')`,
        gt(anchorColumn, earliestAnchor),
        lte(anchorColumn, latestAnchor),
        sql`EXISTS (
          SELECT 1 FROM conversation_messages cm
          WHERE cm.conversation_id = ${conversations.id} AND cm.deleted_at IS NULL
        )`
      )
    )
    .limit(UNRESPONSIVE_BATCH_SIZE)

  let fired = 0
  await mapWithConcurrency(rows, SWEEP_DISPATCH_CONCURRENCY, async (row) => {
    if (!row.anchor) return // defensive: the NOT NULL filter above already excludes this
    const sinceAt = row.anchor.toISOString()
    const silenceMinutes = Math.floor((now.getTime() - row.anchor.getTime()) / 60_000)
    const jobId = `timer:${workflow.triggerType}:${workflow.id}:${row.id}:${sinceAt}`
    const payload = {
      conversationId: row.id,
      conversation: {
        id: row.id,
        status: row.status,
        channel: row.channel,
        priority: row.priority,
        assignedTeamId: row.assignedTeamId,
      },
      workflowId: workflow.id,
      silenceMinutes,
      sinceAt,
    }
    try {
      if (isTeammateUnresponsive) {
        await dispatchConversationTeammateUnresponsive(jobId, payload)
      } else {
        await dispatchConversationCustomerUnresponsive(jobId, payload)
      }
      fired++
    } catch (err) {
      log.error(
        { err, workflowId: workflow.id, conversationId: row.id },
        'unresponsive-trigger dispatch failed; continuing the rest of the batch'
      )
    }
  })
  return fired
}

/** Scan every live customer_unresponsive/teammate_unresponsive workflow with
 *  its own threshold. Returns the total number of synthetic events fired. */
export async function sweepUnresponsiveConversations(now: Date): Promise<number> {
  const liveWorkflows = await db
    .select()
    .from(workflows)
    .where(
      and(
        inArray(workflows.triggerType, UNRESPONSIVE_TRIGGER_TYPES),
        eq(workflows.status, 'live'),
        isNull(workflows.deletedAt)
      )
    )

  let fired = 0
  for (const workflow of liveWorkflows) {
    fired += await scanUnresponsiveForWorkflow(workflow, now)
  }
  return fired
}

// ---------------------------------------------------------------------------
// Timer-driven SLA triggers (support platform §4.6): sla.approaching_breach /
// sla.breached. The actual scan + fire-once marker claim lives in the SLA
// domain (sla.sweep.ts's sweepApproachingSlaBreaches / sweepSlaBreachTriggers
// + claimSlaTimerTriggerMarker, and their ticket twins in
// ticket-sla.sweep.ts) — this section only orchestrates: resolves the
// warning lead (the default, widened by any live workflow that asks for
// more), enqueues a synthetic event per
// scanned candidate, and claims each candidate's marker after its enqueue
// (claim-after-enqueue — see sweepSlaTimerTriggers' doc). See sla.sweep.ts's
// module doc for why this pair dispatches through the STANDARD
// multi-workflow fan-out (dispatchWorkflowTrigger) instead of the unresponsive
// pair's single-workflow dispatchWorkflowTrigger `targetWorkflowId` dispatch.
// ---------------------------------------------------------------------------

function readBreachLeadMinutes(workflow: Pick<Workflow, 'triggerSettings'>): number {
  return (
    parseBreachLeadMinutes(workflow.triggerSettings.breachLeadMinutes) ??
    DEFAULT_BREACH_LEAD_MINUTES
  )
}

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

/** The warning lead the approaching-breach scan uses: DEFAULT_BREACH_LEAD_MINUTES,
 *  widened by the widest lead any live sla.approaching_breach workflow asks for.
 *  Never narrowed: the warning email and webhook fire whether or not a
 *  workflow listens, so a workflow asking for a shorter lead hears at the
 *  default instead (the one fire-once marker per clock can't fire twice). */
async function resolveBreachLeadMinutes(): Promise<number> {
  const approachingWorkflows = await liveWorkflowsForTrigger('sla.approaching_breach')
  return Math.max(DEFAULT_BREACH_LEAD_MINUTES, ...approachingWorkflows.map(readBreachLeadMinutes))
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
 * `sla.approaching_breach` scans at resolveBreachLeadMinutes' lead: the
 * default, or the WIDEST `breachLeadMinutes` across the live workflows of
 * that type when wider (see sla.sweep.ts's module doc for why one scalar
 * marker can't fire each live workflow independently at ITS OWN lead);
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

/**
 * Entry point for the sweep queue's repeating tick: run every pass and log
 * their counts. Any pass failing is a legitimate error (unlike the per-run
 * guards inside them, which are expected races, not failures) and propagates
 * rather than being swallowed here.
 */
export async function sweepWorkflowRuns(now: Date = new Date()): Promise<void> {
  const staleCount = await sweepStaleRunningRuns(now)
  const rescheduledCount = await sweepOrphanedWaitingRuns(now)
  const expiredCount = await sweepExpiredInputWaits(now)
  const assistantExpiredCount = await sweepExpiredAssistantWaits(now)
  const unresponsiveCount = await sweepUnresponsiveConversations(now)
  const slaTimerCount = await sweepSlaTimerTriggers(now)
  if (
    staleCount > 0 ||
    rescheduledCount > 0 ||
    expiredCount > 0 ||
    assistantExpiredCount > 0 ||
    unresponsiveCount > 0 ||
    slaTimerCount > 0
  ) {
    log.info(
      {
        staleCount,
        rescheduledCount,
        expiredCount,
        assistantExpiredCount,
        unresponsiveCount,
        slaTimerCount,
      },
      'workflow-sweep run complete'
    )
  }
}
