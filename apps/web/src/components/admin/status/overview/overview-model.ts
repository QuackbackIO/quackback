/**
 * The Overview's pure rules: how monitors are counted, and which ones are
 * problems to list first.
 */
import type { StatusOverview } from '@/lib/client/queries/status'

export type OverviewMonitor = StatusOverview['monitors'][number]
export type OverviewDecision = StatusOverview['decisions'][number]
type MonitorState = OverviewMonitor['state']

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
