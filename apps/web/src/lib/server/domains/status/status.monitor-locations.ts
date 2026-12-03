/**
 * Locations for the monitor pages: the locations a monitor can be checked
 * from (New monitor's Checked from), and each location's verdict, last
 * check and hourly response time for a monitor checked from more than one
 * (the monitor page's location rows and the chart's location filter).
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  gte,
  statusComponents,
  statusMonitorRollups,
  statusMonitorSourceState,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { toIsoStringOrNull } from '@/lib/shared/utils'
import {
  assignedSourceIds,
  monitorLocationCap,
  monitorSourceRegistry,
  pushSourceOf,
  type MonitorSource,
  type MonitorSourceRegistry,
} from './status.monitor-sources'
import type { MonitorLocationOption, MonitorLocationRow } from './status.monitor-uptime'

const HOUR_MS = 3_600_000

function labelOf(source: Pick<MonitorSource, 'id' | 'label'>): string {
  return source.label?.trim() || source.id
}

/** Every location checks can run from: the enabled probe sources, in id order. */
export function locationOptions(sources: readonly MonitorSource[]): MonitorLocationOption[] {
  return sources
    .filter((s) => s.enabled && s.kind === 'probe')
    .map((s) => ({ id: s.id, label: labelOf(s) }))
}

/**
 * Each location's view of a monitor, in the order it is checked from them;
 * null when the monitor is checked from one location or pushed to.
 */
export async function monitorLocationRows(
  componentId: StatusComponentId,
  now: number,
  registry: MonitorSourceRegistry = monitorSourceRegistry()
): Promise<MonitorLocationRow[] | null> {
  const [component] = await db
    .select({ checkType: statusComponents.checkType, checkSources: statusComponents.checkSources })
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
  if (!component || pushSourceOf(component.checkType)) return null
  const sources = await registry.listSources()
  const assigned = assignedSourceIds(
    component.checkSources,
    sources,
    await monitorLocationCap(sources)
  )
  if (assigned.length <= 1) return null

  const firstHour = Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS
  const [states, rollups] = await Promise.all([
    db
      .select({
        sourceId: statusMonitorSourceState.sourceId,
        verdict: statusMonitorSourceState.verdict,
        lastCheckedAt: statusMonitorSourceState.lastCheckedAt,
        lastLatencyMs: statusMonitorSourceState.lastLatencyMs,
        lastError: statusMonitorSourceState.lastError,
      })
      .from(statusMonitorSourceState)
      .where(eq(statusMonitorSourceState.componentId, componentId)),
    db
      .select({
        sourceId: statusMonitorRollups.sourceId,
        bucketStart: statusMonitorRollups.bucketStart,
        latencyCount: statusMonitorRollups.latencyCount,
        latencySumMs: statusMonitorRollups.latencySumMs,
      })
      .from(statusMonitorRollups)
      .where(
        and(
          eq(statusMonitorRollups.componentId, componentId),
          eq(statusMonitorRollups.granularity, 'hour'),
          gte(statusMonitorRollups.bucketStart, new Date(firstHour))
        )
      ),
  ])

  const byId = new Map(sources.map((s) => [s.id, s]))
  return assigned.map((sourceId) => {
    const state = states.find((s) => s.sourceId === sourceId)
    const hours = new Map(
      rollups
        .filter((r) => r.sourceId === sourceId)
        .map((r) => [r.bucketStart.getTime(), r] as const)
    )
    return {
      sourceId,
      label: labelOf(byId.get(sourceId) ?? { id: sourceId, label: null }),
      verdict: state?.verdict === 'up' || state?.verdict === 'down' ? state.verdict : 'unknown',
      lastCheckedAt: toIsoStringOrNull(state?.lastCheckedAt ?? null),
      lastLatencyMs: state?.lastLatencyMs ?? null,
      lastError: state?.lastError ?? null,
      series: Array.from({ length: 24 }, (_, i) => {
        const start = firstHour + i * HOUR_MS
        const hour = hours.get(start)
        return {
          hourStart: new Date(start).toISOString(),
          avgLatencyMs: hour?.latencyCount
            ? Math.round(Number(hour.latencySumMs) / hour.latencyCount)
            : null,
        }
      }),
    }
  })
}
