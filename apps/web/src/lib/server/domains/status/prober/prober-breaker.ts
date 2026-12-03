/**
 * The probe source's circuit breaker: when many targets fail at once, the
 * likelier cause is our own network, so the source stops confirming Down.
 *
 * Two legs, either of which opens it:
 *
 * - **Hosts.** More than `BREAKER_HOST_RATIO` of the distinct hosts checked
 *   in the last `BREAKER_WINDOW_MS`, and at least `BREAKER_MIN_HOSTS`, newly
 *   failed in that window. A host newly fails when a check of it fails after
 *   a pass, or with no earlier check (so a restart during an outage still
 *   trips). Below `BREAKER_MIN_HOSTS` hosts this leg never trips; a small
 *   install relies on canaries and on the fresh check before an unattended
 *   post.
 * - **Canaries.** A majority of the operator's canary URLs failed their
 *   latest check (`QUACKBACK_MONITOR_CANARY_URLS`, at least `MIN_CANARIES`).
 *
 * While open, the hosts leg holds as long as the hosts that tripped it (those
 * that started failing within the window before it opened, or since) are
 * still more than the ratio of the hosts checked since then. A host that
 * passes leaves that set, so the breaker closes once our network is back and
 * stays open for as long as it is not, however long that is.
 *
 * Everything here is pure; the runtime (`prober-runtime.ts`) feeds it check
 * results and persists the state on the source row.
 */
import { logger } from '@/lib/server/logger'
import type { ProbeRequest } from '../monitor/probe-client'

const log = logger.child({ component: 'status-prober' })

export const BREAKER_WINDOW_MS = 60_000
export const BREAKER_HOST_RATIO = 0.3
export const BREAKER_MIN_HOSTS = 20
/**
 * How long one opening (or renewal) holds the breaker. Short, so a prober
 * that dies while it is open cannot hold it for long.
 */
export const BREAKER_HOLD_MS = 60_000
/** At most one renewal write per this long while the breaker stays open. */
export const BREAKER_RENEW_MS = 15_000

export const MIN_CANARIES = 3
export const DEFAULT_CANARY_INTERVAL_MS = 30_000
export const MIN_CANARY_INTERVAL_MS = 10_000
const CANARY_TIMEOUT_MS = 10_000

interface HostRecord {
  lastCheckedAt: number
  /** When its current failing run started; null while it passes. */
  failingSince: number | null
}

/** Per-host check outcomes for the hosts leg. */
export class HostFailureTracker {
  private readonly hosts = new Map<string, HostRecord>()

  /**
   * Note one counted check of `host`. `fresh` starts its failing run over, as
   * for the re-checks when the breaker closes: a failure then counts as new.
   */
  record(host: string, failed: boolean, at: number, fresh = false): void {
    const record = this.hosts.get(host)
    if (!record || fresh) {
      this.hosts.set(host, { lastCheckedAt: at, failingSince: failed ? at : null })
      return
    }
    record.lastCheckedAt = at
    if (!failed) record.failingSince = null
    else record.failingSince ??= at
  }

  /**
   * Hosts checked at or after `since`, and of those, the ones whose failing
   * run started at or after `since` and still fails.
   */
  count(since: number): { checked: number; failing: number } {
    let checked = 0
    let failing = 0
    for (const record of this.hosts.values()) {
      if (record.lastCheckedAt < since) continue
      checked++
      if (record.failingSince !== null && record.failingSince >= since) failing++
    }
    return { checked, failing }
  }

  /** Forget hosts no monitor checks any more. */
  retain(hosts: ReadonlySet<string>): void {
    for (const host of this.hosts.keys()) if (!hosts.has(host)) this.hosts.delete(host)
  }
}

export function hostsLegTripped(counts: { checked: number; failing: number }): boolean {
  return counts.failing >= BREAKER_MIN_HOSTS && counts.failing > counts.checked * BREAKER_HOST_RATIO
}

/** A target's host as the hosts leg counts it, or null for a URL that does not parse. */
export function targetHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null
  } catch {
    return null
  }
}

export interface CanaryConfig {
  urls: string[]
  intervalMs: number
}

/**
 * Canaries from the environment, or null when there are none.
 *
 * - `QUACKBACK_MONITOR_CANARY_URLS`: http(s) URLs on unrelated providers,
 *   separated by commas or spaces. Unset, empty or `off` disables canaries
 *   (the default). Fewer than `MIN_CANARIES` usable URLs is logged and
 *   disables them: a majority of one or two is one provider's bad minute.
 * - `QUACKBACK_MONITOR_CANARY_INTERVAL`: seconds between canary rounds,
 *   default 30, at least 10.
 */
export function canaryConfig(env: NodeJS.ProcessEnv = process.env): CanaryConfig | null {
  const raw = env.QUACKBACK_MONITOR_CANARY_URLS?.trim() ?? ''
  if (raw === '' || raw.toLowerCase() === 'off') return null
  const urls: string[] = []
  for (const part of raw.split(/[\s,]+/)) {
    if (!part) continue
    let parsed: URL
    try {
      parsed = new URL(part)
    } catch {
      log.error({ url: part }, 'ignoring a canary URL that does not parse')
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      log.error({ url: part }, 'ignoring a canary URL that is not http or https')
      continue
    }
    if (!urls.includes(parsed.href)) urls.push(parsed.href)
  }
  if (urls.length < MIN_CANARIES) {
    log.error(
      { configured: urls.length },
      `monitor canaries are off: QUACKBACK_MONITOR_CANARY_URLS needs at least ${MIN_CANARIES} usable URLs`
    )
    return null
  }
  const seconds = Number(env.QUACKBACK_MONITOR_CANARY_INTERVAL?.trim() || '')
  const intervalMs =
    Number.isFinite(seconds) && seconds > 0
      ? Math.max(MIN_CANARY_INTERVAL_MS, Math.round(seconds * 1000))
      : DEFAULT_CANARY_INTERVAL_MS
  return { urls, intervalMs }
}

/** The probe request for one canary: a plain GET, any 2xx or 3xx is a pass. */
export function canaryRequest(url: string): ProbeRequest {
  return {
    url,
    method: 'GET',
    expectedStatus: ['2xx', '3xx'],
    followRedirects: false,
    timeoutMs: CANARY_TIMEOUT_MS,
  }
}

/**
 * Whether a majority of the configured canaries failed. A canary the probe
 * client could not run (`null`) is not a failure.
 */
export function canaryMajorityFailed(failed: ReadonlyArray<boolean | null>, configured: number) {
  return failed.filter((f) => f === true).length > configured / 2
}
