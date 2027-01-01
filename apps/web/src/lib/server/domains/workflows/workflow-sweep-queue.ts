/**
 * Workflow run sweeper — a five-minute job that reconciles runs stranded
 * outside a durable wait boundary (see sweepWorkflowRuns): a crashed process's
 * stale 'running' rows, and 'waiting' rows whose durable timer went missing.
 *
 * Runs on the Postgres job queue (`lib/server/jobs`). Schedule and retry policy
 * live in `jobs/definitions.ts`. The sweep module is imported statically so
 * `primeJobHandlers()` loads it outside any workspace scope — see
 * sla-breach-sweep-queue.ts for why that matters.
 */
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { db, sql } from '@/lib/server/db'
import { breachTriggerFloor, slaBreachTriggerExists } from '@/lib/server/domains/sla/sla.sweep'
import { ticketSlaBreachTriggerExists } from '@/lib/server/domains/sla/ticket-sla.sweep'
import { registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { kvGet } from '@/lib/server/kv/pg-kv'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { SLA_BREACH_EVENTS_SINCE_KEY, sweepWorkflowRuns } from './workflow-sweep'

// The reporting sweep can mark a breach before its workflow event fires.
// Only the first workflow sweep opens the window. A probe must leave it alone.
registerWorkspaceDeadline('workflow-sweep', async () => {
  const since = await kvGet<string>(SLA_BREACH_EVENTS_SINCE_KEY)
  if (since === null) return null
  const now = new Date()
  const nowIso = now.toISOString()
  const floorIso = breachTriggerFloor(now, new Date(since)).toISOString()
  // Tickets without a customer conversation still need their inline marker.
  const result = await db.execute(sql`
    SELECT ${slaBreachTriggerExists(nowIso, floorIso)}
        OR ${ticketSlaBreachTriggerExists(nowIso, floorIso)} AS due
  `)
  return getExecuteRows<{ due: boolean }>(result)[0]?.due ? now : null
})

export async function runWorkflowSweep(job: ClaimedJob): Promise<void> {
  await sweepWorkflowRuns(new Date(), job)
}

/** One pass with an explicit clock (see runSlaBreachSweepAt). */
export async function runWorkflowSweepAt(now: Date) {
  return sweepWorkflowRuns(now)
}
