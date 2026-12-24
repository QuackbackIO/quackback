import type { WorkflowId } from '@quackback/ids'
import { and, db, eq, events, sql, type Transaction, type Workflow } from '@/lib/server/db'
import {
  PAUSED_WARNING_PREFIX,
  WARNING_WINDOW_PREFIX,
} from '@/lib/server/domains/sla/sla-warning-timers'
import { postponedWarning } from '@/lib/server/domains/sla/sla-warning-clock'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import type { EnqueueJobInput } from '@/lib/server/jobs/job-queue'
import type { DispatchProgress } from './workflow-dispatch-progress'
import { DEFAULT_BREACH_LEAD_MINUTES, parseBreachLeadMinutes } from './workflow.schemas'

export function warningLeadMinutes(workflow: Pick<Workflow, 'triggerSettings'>) {
  return (
    parseBreachLeadMinutes(workflow.triggerSettings.breachLeadMinutes) ??
    DEFAULT_BREACH_LEAD_MINUTES
  )
}

export type WarningLeads = Record<WorkflowId, number>

/** The first dispatch is shared with the agent alert and webhook. Later
 * thresholds get private timers. Group rules due together so the ordinary
 * customer-facing priority and background assignment order still apply. */
export function planWarnings(
  event: SlaApproachingBreachEvent,
  candidates: Workflow[],
  now: number,
  revisedDueAt?: string,
  parked?: DispatchProgress
) {
  const warning = revisedDueAt ? { ...event, data: { ...event.data, dueAt: revisedDueAt } } : event
  const due = Date.parse(warning.data.dueAt)
  const ready: WarningLeads = {}
  const later = new Map<number, WarningLeads>()
  for (const workflow of candidates) {
    const lead = warningLeadMinutes(workflow)
    const at = due - lead * 60_000
    if (!Number.isFinite(at) || at <= now) {
      // Expired or malformed clocks are rejected under the start lock.
      ready[workflow.id] = lead
      continue
    }
    const group = later.get(at) ?? {}
    group[workflow.id] = lead
    later.set(at, group)
  }

  const timers: EnqueueJobInput[] = []
  for (const [at, warningLeads] of later) {
    const leadMinutes = (due - at) / 60_000
    timers.push({
      queue: 'workflow-sla-warning',
      // A later threshold can already own this wall time from before
      // the snooze. Its timer follows the deadline but keeps the old key.
      // A previously dispatched timer can own the same lead. Each
      // parked group has its own stable key across delivery attempts.
      dedupeKey: parked
        ? `${WARNING_WINDOW_PREFIX}${parked.jobId}:${leadMinutes}`
        : revisedDueAt
          ? `workflow-sla-warning:${event.id}:lead:${leadMinutes}`
          : `workflow-sla-warning:${event.id}:${at}`,
      payload: {
        event: warning,
        originalDueAt: event.data.dueAt,
        leadMinutes,
        progress: parked?.warningGroup(warningLeads) ?? { warningLeads },
      },
      runAt: new Date(at),
      maxAttempts: 3,
    })
  }
  return { warning, ready, timers }
}

// The chat can change between grouping the warning and locking a rule.
// A private timer keeps the original date. A dispatch can have a revised
// date after an earlier sibling started, so use the public event there.
export async function recheckAfterSnooze(
  tx: Transaction,
  event: SlaApproachingBreachEvent,
  progress: DispatchProgress
) {
  if (event.data.ticketId || event.data.clock === 'time_to_resolve') return false
  const original =
    progress.originalDueAt ??
    (
      await tx
        .select({ dueAt: sql<string | null>`${events.payload}->>'dueAt'` })
        .from(events)
        .where(and(eq(events.eventId, event.id), eq(events.type, event.type)))
    )[0]?.dueAt
  if (!original || !(await postponedWarning(tx, event, 0, original))) return false
  progress.recheckWarning = { ...event, data: { ...event.data, dueAt: original } }
  return true
}

/** A redelivery must use the original groups, even if the worker was
 * offline long enough for another threshold to pass. A changed lead
 * cannot inherit a job scheduled for the old time. */
export async function dueWarnings(
  event: SlaApproachingBreachEvent,
  candidates: Workflow[],
  progress?: DispatchProgress
) {
  const select = (warning: SlaApproachingBreachEvent, ready: WarningLeads) => ({
    warning,
    pending: candidates.filter((wf) => ready[wf.id] === warningLeadMinutes(wf)),
  })
  if (!progress) return select(event, planWarnings(event, candidates, Date.now()).ready)
  const { warningLeads, remaining, skippedWarnings } = progress.previous
  const parked = progress.dedupeKey?.startsWith(PAUSED_WARNING_PREFIX)
  const saved = warningLeads && select(event, warningLeads)
  if (
    saved &&
    ((!parked && remaining) ||
      skippedWarnings ||
      (!parked && progress.queue !== 'workflow-dispatch') ||
      !saved.pending.length)
  )
    return saved
  // Restrict a retry to the original group. Later thresholds already
  // have private timers and must not join this batch.
  const batch = saved?.pending ?? candidates

  // The public warning can predate a snooze or a Pending ticket. Verify its
  // pause ledger under the same lock used to move the private timers.
  // Keep already due leads together for priority and assignment ordering.
  return db.transaction(async (tx) => {
    const move = await postponedWarning(tx, event, 0, event.data.dueAt)
    if (move?.paused) {
      // No threshold has been selected. Preserve one batch so two already
      // due rules still compete for one customer-facing slot on resume.
      const leads: WarningLeads = {}
      for (const wf of batch) leads[wf.id] = warningLeadMinutes(wf)
      await progress.deferWarning(tx, {
        queue: 'workflow-dispatch',
        dedupeKey: PAUSED_WARNING_PREFIX + progress.jobId,
        payload: { event, progress: progress.warningGroup(leads) },
        // Status may precede the pause ledger. Recheck that short gap.
        runAt: move.pausedAt ? move.runAt : new Date(Date.now() + 10_000),
        maxAttempts: 3,
      })
      return { warning: event, pending: [] }
    }
    if (saved && !parked && !move) return saved
    const { warning, ready, timers } = planWarnings(
      event,
      batch,
      Date.now(),
      move?.deadline,
      parked ? progress : undefined
    )
    await progress.scheduleWarnings(tx, ready, timers, move?.deadline)
    return select(warning, ready)
  })
}
