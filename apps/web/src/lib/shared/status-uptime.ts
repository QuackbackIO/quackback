/**
 * Overall uptime on the public status page (and in its summary and badges):
 * the mean of the shown services' uptime over each range. Client-safe and pure.
 */

/** A service's uptime over each range, 0-100; null with nothing measured. */
export interface StatusUptimeRangesData {
  h24: number | null
  d7: number | null
  d30: number | null
  d90: number | null
}

export type StatusUptimeRange = keyof StatusUptimeRangesData

/** The mean of the services' uptime over one range, skipping those with
 *  nothing measured; null when none was. */
export function overallUptime(
  series: ReadonlyArray<{ uptime: StatusUptimeRangesData }>,
  range: StatusUptimeRange
): number | null {
  const values = series.map((s) => s.uptime[range]).filter((v): v is number => v !== null)
  if (values.length === 0) return null
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

/** Every range's overall uptime. */
export function overallUptimeRanges(
  series: ReadonlyArray<{ uptime: StatusUptimeRangesData }>
): StatusUptimeRangesData {
  return {
    h24: overallUptime(series, 'h24'),
    d7: overallUptime(series, 'd7'),
    d30: overallUptime(series, 'd30'),
    d90: overallUptime(series, 'd90'),
  }
}
