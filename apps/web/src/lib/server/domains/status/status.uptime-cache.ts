/**
 * The public uptime series, kept in this process for a minute.
 *
 * Every visitor to the status page, `summary.json` and an uptime badge reads
 * the same series, and building it scans up to 90 days of hourly rollups per
 * monitor: seconds for a few hundred monitors. So each component's public
 * series is built at most once a minute per process, and concurrent readers
 * of one that is being built wait for that build instead of starting their
 * own.
 *
 * Only the history is held. What a visitor sees now (each service's status,
 * open incidents) is read fresh by the caller, and so is which components
 * they may see: a hidden, deleted or gated component drops out at once. A
 * component's series is keyed by everything of it the series reads
 * (`UptimeComponent`), so pausing or changing its check builds a new one. A
 * downtime, incident or rollup written since shows within the window, as it
 * already does behind a shared cache (`PUBLIC_CACHE_CONTROL`). Writers can run
 * in another process, so nothing here is dropped on a write.
 *
 * Built for four windows: the page's 90 days and the badges' 24 hours (two
 * UTC days), 7 and 30 days. Another window up to 90 days is cut from the
 * smallest of those that covers it, so whatever window a caller asks for,
 * there are at most four builds per component a minute.
 */
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import { readUptimeSeries, type UptimeComponent } from './status.uptime'
import { windowStartMs } from './status.uptime-measured'
import type { UptimeRanges, UptimeSeries } from './status.types'

/** How long a built series is served. */
export const UPTIME_CACHE_TTL_MS = 60_000

/** The windows built, smallest first. Two days hold the last 24 hours. */
const BUILT_WINDOWS = [2, 7, 30, 90] as const

/**
 * The window in effect: QUACKBACK_STATUS_UPTIME_CACHE_MS overrides it (0
 * turns the cache off). Production only by default: in development and tests
 * a row written by hand or by a test shows on the next read.
 */
export function uptimeCacheTtlMs(): number {
  const override = process.env.QUACKBACK_STATUS_UPTIME_CACHE_MS
  if (override !== undefined && override !== '') {
    const ms = Number(override)
    if (Number.isFinite(ms) && ms >= 0) return ms
  }
  return process.env.NODE_ENV === 'production' ? UPTIME_CACHE_TTL_MS : 0
}

interface Entry {
  series: Promise<UptimeSeries>
  /**
   * Counted from when the build settles, so a build that outlasts the window
   * is still shared. One still running after five windows is given up on.
   */
  expiresAt: number
}

/**
 * One entry per workspace, component and window, dropped once it expires, so
 * the process holds only what was read in the last window. The bound is a
 * backstop: a 90-day series is about 10 KB.
 */
const entries = new Map<string, Entry>()
const MAX_ENTRIES = 10_000

function keyOf(c: UptimeComponent, windowDays: number, now: Date): string {
  return [
    currentWorkspaceNamespace(),
    windowDays,
    // The window moves at UTC midnight.
    windowStartMs(windowDays, now),
    c.id,
    c.checkType,
    c.downStatus,
    c.pausedAt?.getTime() ?? '',
    c.firstUpAt?.getTime() ?? '',
    c.createdAt.getTime(),
  ].join('|')
}

function keep(key: string, entry: Entry) {
  entries.delete(key)
  entries.set(key, entry)
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next()
    if (oldest.done) break
    entries.delete(oldest.value)
  }
}

/** Drop `filled` once `ttl` has passed, or at once when the build failed. */
function expire(filled: Array<[string, Entry]>, settled: Promise<unknown>, ttl: number) {
  const drop = () => {
    for (const [key, entry] of filled) if (entries.get(key) === entry) entries.delete(key)
  }
  settled.then(
    () => {
      const expiresAt = Date.now() + ttl
      for (const [, entry] of filled) entry.expiresAt = expiresAt
      setTimeout(drop, ttl).unref()
    },
    // A failed build is not kept: the next reader tries again.
    drop
  )
}

/** `series` (built for a longer window) as it reads over the last `windowDays`. */
function narrow(series: UptimeSeries, windowDays: number, now: Date): UptimeSeries {
  const first = new Date(windowStartMs(windowDays, now)).toISOString().slice(0, 10)
  const cut = ({ h24, d7, d30, d90 }: UptimeRanges): UptimeRanges => ({
    h24,
    d7: windowDays >= 7 ? d7 : null,
    d30: windowDays >= 30 ? d30 : null,
    d90: windowDays >= 90 ? d90 : null,
  })
  return {
    componentId: series.componentId,
    days: series.days.filter((d) => d.date >= first),
    uptime: cut(series.uptime),
    measuredMs: cut(series.measuredMs),
  }
}

/**
 * The public uptime series of `components` (already filtered for the
 * viewer), in their order, from this process's copy when it has a fresh one.
 */
export async function readPublicUptimeSeries(
  components: UptimeComponent[],
  windowDays: number
): Promise<UptimeSeries[]> {
  const now = new Date()
  const ttl = uptimeCacheTtlMs()
  const built = BUILT_WINDOWS.find((w) => w >= windowDays)
  if (ttl === 0 || built === undefined) {
    return readUptimeSeries(components, windowDays, now, 'public')
  }

  const nowMs = now.getTime()
  const keys = components.map((c) => keyOf(c, built, now))
  const found = keys.map((key) => {
    const entry = entries.get(key)
    return entry && entry.expiresAt > nowMs ? entry : undefined
  })
  const missing = components.filter((_, i) => !found[i])

  if (missing.length > 0) {
    // One build for every component missing, shared by later readers.
    const build = readUptimeSeries(missing, built, now, 'public').then(
      (list) => new Map(list.map((s) => [s.componentId, s]))
    )
    const filled: Array<[string, Entry]> = []
    for (const [i, c] of components.entries()) {
      if (found[i]) continue
      const entry: Entry = {
        series: build.then((byId) => byId.get(c.id)!),
        expiresAt: nowMs + 5 * ttl,
      }
      keep(keys[i], entry)
      filled.push([keys[i], entry])
      found[i] = entry
    }
    expire(filled, build, ttl)
  }

  const series = await Promise.all(found.map((entry) => entry!.series))
  return built === windowDays ? series : series.map((s) => narrow(s, windowDays, now))
}
