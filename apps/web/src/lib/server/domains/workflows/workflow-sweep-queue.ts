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
import { breachTriggerFloor, nextSlaTriggerClock } from '@/lib/server/domains/sla/sla.sweep'
import { nextTicketSlaTriggerClock } from '@/lib/server/domains/sla/ticket-sla.sweep'
import { registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { kvGetSql } from '@/lib/server/kv/pg-kv'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import {
  liveWarningSettings,
  resolveBreachLeadMinutes,
  SLA_BREACH_EVENTS_SINCE_KEY,
  sweepWorkflowRuns,
} from './workflow-sweep'

// The reporting sweep can mark a breach before its workflow event fires.
// Only the first workflow sweep opens the window. A probe must leave it alone.
export function workflowSlaDeadlineSql(now: Date) {
  const nowIso = now.toISOString()
  const floorIso = sql`(SELECT floor_iso FROM breach_window)`
  // One pass per partial index. A missing first sweep leaves the breach
  // floor null, while future clocks can already need a warning.
  return sql`
    WITH breach_window AS (
      SELECT greatest(value #>> '{}', ${breachTriggerFloor(now).toISOString()}) AS floor_iso
      FROM (${kvGetSql(SLA_BREACH_EVENTS_SINCE_KEY)}) AS since
    )
    SELECT LEAST(${nextSlaTriggerClock(nowIso, floorIso)},
                 ${nextTicketSlaTriggerClock(nowIso, floorIso)}) AS due_at,
           (${liveWarningSettings()}) AS settings
  `
}

registerWorkspaceDeadline('workflow-sweep', async () => {
  const now = new Date()
  const result = await db.execute(workflowSlaDeadlineSql(now))
  const [row] = getExecuteRows<{
    due_at: string | null
    settings: Record<string, unknown>[] | null
  }>(result)
  if (!row?.due_at) return null
  if (row.due_at === now.toISOString()) return now
  const lead = resolveBreachLeadMinutes(row.settings)
  return new Date(Math.max(now.getTime(), Date.parse(row.due_at) - lead * 60_000))
})

export async function runWorkflowSweep(job: ClaimedJob): Promise<void> {
  await sweepWorkflowRuns(new Date(), job)
}

/** One pass with an explicit clock (see runSlaBreachSweepAt). */
export async function runWorkflowSweepAt(now: Date) {
  return sweepWorkflowRuns(now)
}
