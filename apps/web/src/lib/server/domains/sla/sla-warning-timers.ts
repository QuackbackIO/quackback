import type { ConversationId, TicketId } from '@quackback/ids'
import { sql, type Transaction } from '@/lib/server/db'
import { noteInsertedWork } from '@/lib/server/jobs/job-queue'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { SLA_CLOCKS, warningAppliedAt } from './sla-clock-fields'

export const PAUSED_WARNING_PREFIX = 'workflow-sla-warning:plan:'
// A new timer can inherit the unstarted rules from a partly delivered
// batch. Its own first committed start also marks the wait handled.
export const WARNING_WINDOW_PREFIX = 'workflow-sla-warning:window:'

/** Move only a private timer for this exact clock. An earlier, already
 * delivered window and the public event keep their original timestamps.
 * Commit with the pause ledger, so a restart cannot leave the old wake
 * time attached to the new deadline. */
export async function shiftWarningTimers(
  tx: Transaction,
  subject: { conversationId: ConversationId } | { ticketId: TicketId },
  stamp: Record<string, unknown> & { appliedAt: string },
  patch: Record<string, unknown>
) {
  const ticket = 'ticketId' in subject
  // A ticket warning also names its conversation. Resuming either
  // target must leave the other's parked batches asleep.
  const who = ticket
    ? sql`payload #>> '{event,data,ticketId}'=${subject.ticketId}`
    : sql`payload #>> '{event,data,conversationId}'=${subject.conversationId}
          AND payload #>> '{event,data,ticketId}' IS NULL`
  // A warning first claimed inside the pause still has all of its
  // leads together. Wake that batch without changing its original date.
  // The planner checks the entire pause history before moving any lead.
  if (patch.pausedAt === null) {
    const result = await tx.execute(sql`
      UPDATE job_queue SET run_at=now(), updated_at=now()
      WHERE queue='workflow-dispatch' AND status='pending'
        AND dedupe_key LIKE ${PAUSED_WARNING_PREFIX + '%'}
        AND ${who}
      RETURNING job_id
    `)
    const rows = getExecuteRows<{ job_id: string }>(result)
    if (rows.length)
      noteInsertedWork(
        tx,
        rows.map((row) => row.job_id)
      )
  }
  const clocks = ticket
    ? [{ clock: 'time_to_resolve', dueField: 'timeToResolveDueAt' }]
    : SLA_CLOCKS
  const resumed = !ticket && patch.pausedAt === null
  for (const { clock, dueField } of clocks) {
    const before = stamp[dueField]
    // A reapplication can clear a snooze without changing the deadline.
    // Restore the private lead even if the pause patch omitted that clock.
    const after = resumed && !(dueField in patch) ? before : patch[dueField]
    if (typeof before !== 'string' || typeof after !== 'string' || (!resumed && before === after))
      continue
    const result = await tx.execute(sql`
      UPDATE job_queue SET
        run_at=${after}::timestamptz - (payload->>'leadMinutes')::int * interval '1 minute',
        payload=jsonb_set(payload, '{event,data,dueAt}', to_jsonb(${after}::text)),
        updated_at=now()
      WHERE queue='workflow-sla-warning' AND status='pending'
        AND (NOT (payload->'progress' ? 'remaining')
          OR (dedupe_key LIKE ${WARNING_WINDOW_PREFIX + '%'} AND NOT (payload->'progress' ? 'wait')))
        AND ${who} AND payload #>> '{event,data,clock}'=${clock}
        AND payload #>> '{event,data,dueAt}'=${before}
        AND payload #>> '{event,timestamp}' >= ${warningAppliedAt(clock, stamp)}::text
        AND payload ? 'leadMinutes'
      RETURNING job_id
    `)
    const rows = getExecuteRows<{ job_id: string }>(result)
    if (rows.length)
      noteInsertedWork(
        tx,
        rows.map((row) => row.job_id)
      )
  }
}
