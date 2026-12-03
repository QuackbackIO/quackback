/**
 * Heartbeat miss sweep: a per-minute job that confirms Down for heartbeat
 * monitors whose ping is overdue (`runHeartbeatSweep` in status.heartbeat.ts).
 *
 * Gated on a deadline (`deadlines.ts`): the earliest `last_ping_at + period +
 * grace` among live, unpaused heartbeats that are not Down, so a workspace
 * whose heartbeats ping on time ticks only when one could be missed, and a
 * workspace with none never ticks or wakes for it. Schedule and retry policy
 * live in `jobs/definitions.ts`.
 */
import { logger } from '@/lib/server/logger'
import { dueWithin, registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { nextHeartbeatMissAt, runHeartbeatSweep } from './status.heartbeat'

const log = logger.child({ component: 'status-heartbeat-sweep' })

const QUEUE = 'status-heartbeat-sweep'

registerWorkspaceDeadline(QUEUE, () => nextHeartbeatMissAt())

/** The cron gate: could a heartbeat be missed inside the next minute? */
export function isHeartbeatSweepDue(): Promise<boolean> {
  return dueWithin(QUEUE, 60_000)
}

export async function runHeartbeatSweepJob(): Promise<void> {
  const result = await runHeartbeatSweep()
  if (result.down > 0) log.info(result, 'heartbeat sweep confirmed missed heartbeats')
}
