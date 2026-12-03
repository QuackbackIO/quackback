/**
 * The escalation sweep: a per-minute job that posts monitor incidents nobody
 * acted on, through the unattended post guard (`runEscalationSweep`,
 * status.monitor-escalation.ts). Confirm first posts at `post_at`; Post
 * automatically and a reopen are due at confirmation.
 *
 * Gated on a deadline (`deadlines.ts`): the earliest `post_at` among open Not
 * posted downtimes on visible monitors. A workspace with none never ticks or
 * wakes for it. The downtime row is the only truth: Snooze moves `post_at`,
 * a guard that holds a post back leaves `post_at` passed so the next minute
 * tries again, and a crash or deploy mid-post retries on the next tick.
 * Schedule and retry policy live in `jobs/definitions.ts`; every collaborator
 * is imported statically so `primeJobHandlers()` loads it outside any
 * workspace scope.
 */
import { logger } from '@/lib/server/logger'
import { dueWithin, registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { nextEscalationAt, runEscalationSweep } from './status.monitor-escalation'

const log = logger.child({ component: 'status-escalation-sweep' })

const QUEUE = 'status-escalation-sweep'
const SLOT_MS = 60_000

registerWorkspaceDeadline(QUEUE, nextEscalationAt)

/** The cron gate: is a Not posted incident due inside the next minute? */
export function isEscalationSweepDue(): Promise<boolean> {
  return dueWithin(QUEUE, SLOT_MS)
}

export async function runEscalationSweepJob(): Promise<void> {
  const result = await runEscalationSweep(new Date())
  if (result.posted > 0 || result.blocked > 0) {
    log.info(result, 'escalation sweep complete')
  }
}
