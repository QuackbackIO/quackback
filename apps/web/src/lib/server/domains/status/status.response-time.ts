/**
 * Response time for the public status page's charts: each of the last 24
 * hours' median latency (p50, from the hourly rollups' histograms), with
 * every location's counts for an hour merged first. Only monitors the page
 * already shows, and whose chart is turned on, are asked for (the caller
 * filters), so nothing here decides visibility.
 */
import type { StatusComponentId } from '@quackback/ids'
import { and, db, eq, gte, inArray, statusMonitorRollups } from '@/lib/server/db'
import {
  HOUR_MS,
  emptyCounts,
  hourStart,
  latencyPercentile,
  mergeCounts,
  type RollupCounts,
} from './prober/prober-rollups'

/** Hours the chart covers, the current one last. */
export const RESPONSE_TIME_HOURS = 24

export interface ResponseTimePoint {
  /** The hour's start, ISO. */
  hourStart: string
  /** Median latency in ms; null when no check in the hour measured one. */
  p50Ms: number | null
}

export interface ResponseTimeSeries {
  componentId: StatusComponentId
  points: ResponseTimePoint[]
}

/** One series per monitor with at least one measured hour, in the order asked. */
export async function readResponseTimeSeries(
  componentIds: readonly StatusComponentId[],
  now = new Date()
): Promise<ResponseTimeSeries[]> {
  if (componentIds.length === 0) return []
  const firstHour = hourStart(now.getTime()) - (RESPONSE_TIME_HOURS - 1) * HOUR_MS
  const r = statusMonitorRollups
  const rows = await db
    .select({
      componentId: r.componentId,
      bucketStart: r.bucketStart,
      latencyCount: r.latencyCount,
      latencyMaxMs: r.latencyMaxMs,
      latencyBuckets: r.latencyBuckets,
    })
    .from(r)
    .where(
      and(
        inArray(r.componentId, [...componentIds]),
        eq(r.granularity, 'hour'),
        gte(r.bucketStart, new Date(firstHour))
      )
    )

  const byMonitor = new Map<string, Map<number, RollupCounts>>()
  for (const row of rows) {
    const hours = byMonitor.get(row.componentId) ?? new Map<number, RollupCounts>()
    const at = row.bucketStart.getTime()
    hours.set(at, mergeCounts(hours.get(at) ?? emptyCounts(), { ...emptyCounts(), ...row }))
    byMonitor.set(row.componentId, hours)
  }

  return componentIds.flatMap((componentId) => {
    const hours = byMonitor.get(componentId)
    const points = Array.from({ length: RESPONSE_TIME_HOURS }, (_, i) => {
      const start = firstHour + i * HOUR_MS
      const counts = hours?.get(start)
      return {
        hourStart: new Date(start).toISOString(),
        p50Ms: counts && counts.latencyCount > 0 ? latencyPercentile(counts, 50) : null,
      }
    })
    return points.some((p) => p.p50Ms !== null) ? [{ componentId, points }] : []
  })
}
