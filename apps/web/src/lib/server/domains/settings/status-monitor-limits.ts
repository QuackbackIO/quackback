/**
 * The plan limits for checked status monitors, as pure functions of the
 * limits. Callers read the limits once (`getTierLimits`) and pass them in, so
 * a scheduler loop or a transaction never reads settings for each monitor;
 * `tier-enforce.ts` has wrappers that read the active workspace's limits.
 */
import { e2eMonitorClock } from '@/lib/server/e2e-harness/monitors'
import { TierLimitError } from '../../errors/tier-limit-error'
import type { TierLimits } from './tier-limits.types'

/** The shortest interval any monitor is checked at, whatever the plan. */
export const STATUS_MONITOR_INTERVAL_FLOOR_SECONDS = 30

/** Whether the plan includes checked monitors at all (Free does not). */
export function checkedMonitorsAllowed(limits: Pick<TierLimits, 'maxStatusMonitors'>): boolean {
  return limits.maxStatusMonitors !== 0
}

/**
 * The shortest interval a monitor may run at: the plan minimum, never below
 * 30 seconds. The e2e harness alone may lower the 30 (`e2e-harness/monitors.ts`).
 */
export function monitorIntervalFloor(
  limits: Pick<TierLimits, 'minStatusMonitorIntervalSeconds'>
): number {
  const floor = e2eMonitorClock('intervalFloorSeconds') ?? STATUS_MONITOR_INTERVAL_FLOOR_SECONDS
  return Math.max(limits.minStatusMonitorIntervalSeconds ?? floor, floor)
}

/**
 * The interval a monitor actually runs at: its own, raised to the plan's
 * floor. Applied at schedule time, so a lower plan never rewrites a
 * monitor's stored interval and a higher one restores it.
 */
export function monitorIntervalWithinPlan(
  seconds: number,
  limits: Pick<TierLimits, 'minStatusMonitorIntervalSeconds'>
): number {
  return Math.max(seconds, monitorIntervalFloor(limits))
}

/**
 * The refusal for adding a checked monitor when `count` already exist, or
 * null when the plan has room. Counts hidden monitors too; manual monitors
 * are not counted.
 */
export function statusMonitorLimitError(
  count: number,
  limits: Pick<TierLimits, 'maxStatusMonitors'>
): TierLimitError | null {
  const max = limits.maxStatusMonitors
  if (max === null || count < max) return null
  return new TierLimitError({
    limit: 'maxStatusMonitors',
    current: count,
    max,
    message:
      max === 0
        ? 'Checked monitors are not included on your plan. Upgrade to add them.'
        : `You've reached your plan's checked monitors limit (${max}). Upgrade to add more.`,
  })
}
