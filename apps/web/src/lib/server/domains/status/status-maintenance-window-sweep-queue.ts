/**
 * The maintenance window sweep: a per-minute job that moves each window whose
 * occurrence ended on to its next one, and opens every Down maintenance held
 * back once its hold lifts (`runMaintenanceWindowSweep`,
 * status.maintenance-occurrences.ts).
 *
 * Gated on a deadline (`deadlines.ts`): the earliest occurrence end, or now
 * while a held Down waits. A workspace with no windows and no held Down never
 * ticks or wakes for it. Schedule and retry policy live in
 * `jobs/definitions.ts`; every collaborator is imported statically so
 * `primeJobHandlers()` loads it outside any workspace scope.
 */
import { logger } from '@/lib/server/logger'
import { dueWithin, registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import {
  nextMaintenanceWindowTickAt,
  runMaintenanceWindowSweep,
} from './status.maintenance-occurrences'

const log = logger.child({ component: 'status-maintenance-window-sweep' })

const QUEUE = 'status-maintenance-window-sweep'
const SLOT_MS = 60_000

registerWorkspaceDeadline(QUEUE, nextMaintenanceWindowTickAt)

/** The cron gate: does an occurrence end, or a held Down wait, inside the next minute? */
export function isMaintenanceWindowSweepDue(): Promise<boolean> {
  return dueWithin(QUEUE, SLOT_MS)
}

export async function runMaintenanceWindowSweepJob(): Promise<void> {
  const result = await runMaintenanceWindowSweep(new Date())
  if (result.moved > 0 || result.opened > 0) {
    log.info(result, 'maintenance window sweep complete')
  }
}
