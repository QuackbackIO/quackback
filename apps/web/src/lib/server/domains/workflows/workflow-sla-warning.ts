import type { WorkflowId } from '@quackback/ids'
import type { Workflow } from '@/lib/server/db'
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
  now: number
) {
  const due = Date.parse(event.data.dueAt)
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
    timers.push({
      queue: 'workflow-sla-warning',
      dedupeKey: `workflow-sla-warning:${event.id}:${at}`,
      payload: {
        event,
        originalDueAt: event.data.dueAt,
        leadMinutes: (due - at) / 60_000,
        progress: { warningLeads },
      },
      runAt: new Date(at),
      maxAttempts: 3,
    })
  }
  return { ready, timers }
}

/** A redelivery must use the original groups, even if the worker was
 * offline long enough for another threshold to pass. A changed lead
 * cannot inherit a job scheduled for the old time. */
export async function dueWarnings(
  event: SlaApproachingBreachEvent,
  candidates: Workflow[],
  progress?: DispatchProgress
) {
  let selected = progress?.previous.warningLeads
  if (!selected) {
    const { ready, timers } = planWarnings(event, candidates, Date.now())
    await progress?.scheduleWarnings(ready, timers)
    selected = ready
  }
  return candidates.filter((wf) => selected[wf.id] === warningLeadMinutes(wf))
}
