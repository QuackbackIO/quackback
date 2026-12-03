/**
 * The Overview's pure rules: when Snooze suggests posting, how monitors are
 * counted, and which ones are problems to list first.
 */
import type { StatusOverview } from '@/lib/client/queries/status'

export type OverviewMonitor = StatusOverview['monitors'][number]
export type OverviewDecision = StatusOverview['decisions'][number]
type MonitorState = OverviewMonitor['state']

const MINUTE_MS = 60_000
const QUARTER_MS = 15 * MINUTE_MS

/** About 30 minutes ahead, to the nearest quarter hour ("Snooze until 10:15"). */
export function suggestedSnooze(now: Date): Date {
  const target = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS + 30 * MINUTE_MS
  // Every time zone's offset is whole quarter hours, so a UTC quarter hour is
  // a quarter hour on every clock.
  return new Date(Math.round(target / QUARTER_MS) * QUARTER_MS)
}

export function monitorCounts(monitors: Pick<OverviewMonitor, 'state'>[]) {
  const counts: Record<MonitorState, number> = { up: 0, down: 0, paused: 0, pending: 0, manual: 0 }
  for (const m of monitors) counts[m.state]++
  return counts
}

/** Down monitors, then Manual ones whose status is not Operational. */
export function problemMonitors<T extends { state: MonitorState; status: string }>(
  monitors: T[]
): T[] {
  return [
    ...monitors.filter((m) => m.state === 'down'),
    ...monitors.filter((m) => m.state === 'manual' && m.status !== 'operational'),
  ]
}
