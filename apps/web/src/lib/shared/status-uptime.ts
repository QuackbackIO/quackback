/**
 * Overall uptime on the public status page (and in its summary and badges).
 * Client-safe and pure.
 *
 * - The page's headline and `summary.json` show the mean of the services'
 *   uptime over each range, leaving out services with under a day of
 *   measured history, so a monitor added minutes ago cannot swing it.
 * - The whole-page badge weights each service by its measured time.
 */

/** A service's uptime over each range, 0-100; null with nothing measured. */
export interface StatusUptimeRangesData {
  h24: number | null
  d7: number | null
  d30: number | null
  d90: number | null
}

export type StatusUptimeRange = keyof StatusUptimeRangesData

/** Milliseconds measured over each range; null past the window read. */
export type StatusMeasuredRangesData = StatusUptimeRangesData

/** One service's uptime and the time measured behind it. */
export interface StatusUptimeInput {
  uptime: StatusUptimeRangesData
  /** Absent in page data from a server older than this field. */
  measuredMs?: StatusMeasuredRangesData
}

/** Measured history a service needs before it counts toward the headline. */
export const HEADLINE_MIN_HISTORY_MS = 24 * 60 * 60 * 1000

/** A service's measured time over the widest range read. */
function historyMs(s: StatusUptimeInput): number {
  const { h24, d7, d30, d90 } = s.measuredMs ?? {}
  return Math.max(0, h24 ?? 0, d7 ?? 0, d30 ?? 0, d90 ?? 0)
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/**
 * The headline uptime over one range: the mean of the services measured in
 * it that have at least a day of history. When none has, the mean of every
 * service measured in it; null when none was.
 */
export function overallUptime(
  series: ReadonlyArray<StatusUptimeInput>,
  range: StatusUptimeRange
): number | null {
  const measured = series.filter((s) => s.uptime[range] !== null)
  const established = measured.filter((s) => historyMs(s) >= HEADLINE_MIN_HISTORY_MS)
  return mean((established.length > 0 ? established : measured).map((s) => s.uptime[range]!))
}

/** Every range's headline uptime. */
export function overallUptimeRanges(
  series: ReadonlyArray<StatusUptimeInput>
): StatusUptimeRangesData {
  return {
    h24: overallUptime(series, 'h24'),
    d7: overallUptime(series, 'd7'),
    d30: overallUptime(series, 'd30'),
    d90: overallUptime(series, 'd90'),
  }
}

/**
 * The services' uptime over one range, each weighted by the time measured
 * in it; null when none was measured.
 */
export function weightedUptime(
  series: ReadonlyArray<StatusUptimeInput>,
  range: StatusUptimeRange
): number | null {
  let weight = 0
  let sum = 0
  for (const s of series) {
    const pct = s.uptime[range]
    const ms = s.measuredMs?.[range] ?? 0
    if (pct === null || ms <= 0) continue
    weight += ms
    sum += pct * ms
  }
  return weight > 0 ? sum / weight : null
}
