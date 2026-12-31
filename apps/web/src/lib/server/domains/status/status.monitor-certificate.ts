/**
 * Certificate expiry warnings: a checked monitor with "Warn N days before
 * expiry" tells the team (`status.monitor_cert_expiring`) when its
 * certificate crosses a threshold, once per threshold for each certificate.
 *
 * Run after the prober's flush is written, from the last check each source
 * saw. The monitor's state row holds the certificate last warned about (its
 * expiry) and the threshold it was warned at, and is moved by a
 * compare-and-set, so several locations seeing the same certificate warn
 * once. A certificate first seen past several thresholds warns once, at the
 * most urgent. A renewed certificate expires later, so its thresholds are
 * told afresh; one that expires earlier than the one last warned about (two
 * locations served different certificates) is not.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  or,
  statusComponents,
  statusMonitorState,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorCertExpiring } from '@/lib/server/events/catalogue'
import { componentReadFilter } from '@/lib/server/policy/status'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status-certificate' })
const DAY_MS = 86_400_000

/** Whole days from `at` to `expiresAt`. */
export function certDaysLeft(expiresAt: Date, at: Date): number {
  return Math.floor((expiresAt.getTime() - at.getTime()) / DAY_MS)
}

/** The most urgent threshold crossed (the smallest one at or above the days left), or null. */
export function crossedThreshold(warnDays: readonly number[], daysLeft: number): number | null {
  const crossed = warnDays.filter((days) => daysLeft <= days)
  return crossed.length > 0 ? Math.min(...crossed) : null
}

function warnDaysOf(config: Record<string, unknown> | null): number[] {
  const days = config?.certExpiryWarnDays
  return Array.isArray(days) ? days.filter((d): d is number => typeof d === 'number') : []
}

/** Warn for each last check whose certificate crossed one of its monitor's thresholds. */
export async function recordCertificateWarnings(
  checks: ReadonlyArray<{
    componentId: StatusComponentId
    checkedAt: Date
    certExpiresAt?: Date | null
  }>
): Promise<number> {
  const seen = checks.filter((c): c is typeof c & { certExpiresAt: Date } => !!c.certExpiresAt)
  if (seen.length === 0) return 0
  const monitors = await db
    .select({
      id: statusComponents.id,
      name: statusComponents.name,
      checkConfig: statusComponents.checkConfig,
    })
    .from(statusComponents)
    .where(
      and(
        inArray(
          statusComponents.id,
          seen.map((c) => c.componentId)
        ),
        componentReadFilter('team')
      )
    )
  const byId = new Map(monitors.map((m) => [m.id as string, m]))

  let warned = 0
  for (const check of seen) {
    const monitor = byId.get(check.componentId)
    if (!monitor) continue
    const daysLeft = certDaysLeft(check.certExpiresAt, check.checkedAt)
    const threshold = crossedThreshold(warnDaysOf(monitor.checkConfig), daysLeft)
    if (threshold === null) continue
    try {
      const told = await db.transaction(async (tx) => {
        const s = statusMonitorState
        const [moved] = await tx
          .update(s)
          .set({ certExpiresAt: check.certExpiresAt, certWarnedDays: threshold })
          .where(
            and(
              eq(s.componentId, monitor.id),
              or(
                isNull(s.certExpiresAt),
                // A renewal: only a later expiry, so two locations served
                // different certificates don't warn on every flush.
                lt(s.certExpiresAt, check.certExpiresAt),
                and(
                  eq(s.certExpiresAt, check.certExpiresAt),
                  or(isNull(s.certWarnedDays), gt(s.certWarnedDays, threshold))
                )
              )
            )
          )
          .returning({ componentId: s.componentId })
        if (!moved) return false
        await emit(tx, statusMonitorCertExpiring, {
          payload: {
            version: 1,
            componentId: monitor.id,
            componentName: monitor.name,
            expiresAt: check.certExpiresAt.toISOString(),
            daysLeft,
            thresholdDays: threshold,
          },
          actor: { type: 'system' },
          entityId: monitor.id,
          context: { source: 'monitor' },
        })
        return true
      })
      if (told) warned += 1
    } catch (err) {
      // The counts are already written; a warning that failed is tried again
      // with the next flush, since nothing was recorded for it.
      log.warn({ err, component_id: monitor.id }, 'certificate warning failed')
    }
  }
  return warned
}
