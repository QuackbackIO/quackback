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
 * Only checks that say something about our own network feed the hosts leg
 * (`breakerReading`): a transport or lookup failure is a failure, and so is
 * a wrong answer (every target answering 503 at once is likelier a proxy or
 * portal in our own egress than every site failing); a check refused before
 * any network (a blocked address, an invalid request) or not run at all is
 * left out.
 *
 * **Pooled mode.** One source checks many workspaces' targets, and any of
 * them can add monitors on hosts that fail on purpose. So that no workspace
 * can hold every workspace's Downs:
 *
 * - each workspace counts for at most `BREAKER_MAX_HOSTS_PER_WORKSPACE`
 *   failing hosts, so opening takes failures across several workspaces;
 * - hosts are counted by registrable name (`breakerHostKey`), so the
 *   subdomains of one name are one host;
 * - a lookup failure counts only for a host seen passing, so names that never
 *   resolved count for nothing.
 *
 * Canaries are the stronger signal there, and a pooled prober without them
 * logs a warning.
 *
 * Everything here is pure; the runtime (`prober-runtime.ts`) feeds it check
 * results and persists the state on the source row.
 */
import { isIP } from 'node:net'
import { logger } from '@/lib/server/logger'
import type { ProbeRequest, ProbeResult } from '../monitor/probe-client'
import type { ProbeCause } from '../monitor/probe-request'

const log = logger.child({ component: 'status-prober' })

export const BREAKER_WINDOW_MS = 60_000
export const BREAKER_HOST_RATIO = 0.3
export const BREAKER_MIN_HOSTS = 20
/**
 * Pooled mode: the most failing hosts one workspace counts for. With
 * `BREAKER_MIN_HOSTS` at 20, opening takes failures in at least four
 * workspaces.
 */
export const BREAKER_MAX_HOSTS_PER_WORKSPACE = 5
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
  /** Whether a check of it ever passed (pooled: lookup failures count only then). */
  passed: boolean
  /** Pooled: the workspaces that checked it, with when each last did. */
  workspaces: Map<string, number>
}

/** What one check says about our own network (`breakerReading`). */
export type BreakerReading = 'pass' | 'fail' | 'fail_dns'

/**
 * A transport failure, or the target answered wrong: from every target at
 * once, either is likelier our own egress.
 */
const FAILURE_CAUSES: ReadonlySet<ProbeCause> = new Set([
  'timeout',
  'connection',
  'connection_refused',
  'tls',
  'tls_handshake',
  'status_code',
  'keyword_missing',
  'keyword_present',
  'dns_mismatch',
  'bad_redirect',
  'redirect_loop',
  'too_many_redirects',
])
const LOOKUP_CAUSES: ReadonlySet<ProbeCause> = new Set(['dns', 'dns_no_records', 'dns_server'])

/**
 * What a check says about our own network: `fail` for a transport failure or
 * a wrong answer, `fail_dns` for a lookup failure, `pass` when it passed, and
 * null when it says nothing (not checked, refused before any network).
 */
export function breakerReading(
  result: Pick<ProbeResult, 'outcome' | 'cause'>
): BreakerReading | null {
  if (result.outcome === 'up') return 'pass'
  if (result.outcome !== 'down' || !result.cause) return null
  if (FAILURE_CAUSES.has(result.cause)) return 'fail'
  if (LOOKUP_CAUSES.has(result.cause)) return 'fail_dns'
  return null
}

/** Second-level labels under a country code that are registries, not names. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go'])

/**
 * The name a host is counted under in pooled mode: its registrable name,
 * approximated as the last two labels, or three under a country code with a
 * registry second level (`acme.co.uk`). Addresses and single labels are kept.
 */
export function breakerHostKey(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (isIP(name)) return name
  const labels = name.split('.')
  if (labels.length <= 2) return name
  const tld = labels[labels.length - 1]
  const second = labels[labels.length - 2]
  const keep = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2
  return labels.slice(-keep).join('.')
}

export interface RecordOptions {
  /** Start its failing run over, as for the re-checks when the breaker closes. */
  fresh?: boolean
  /** The workspace whose monitor checked it (pooled mode). */
  workspace?: string
  /** The failure was a lookup failure. */
  dns?: boolean
}

/** Per-host check outcomes for the hosts leg. */
export class HostFailureTracker {
  private readonly hosts = new Map<string, HostRecord>()
  private readonly pooled: boolean

  constructor(options: { pooled?: boolean } = {}) {
    this.pooled = options.pooled ?? false
  }

  /**
   * Note one counted check of `host`. `fresh` starts its failing run over, as
   * for the re-checks when the breaker closes: a failure then counts as new.
   * In pooled mode a lookup failure of a host never seen passing is noted as
   * checked, not failing.
   */
  record(host: string, failed: boolean, at: number, options: RecordOptions = {}): void {
    const ignoredFailure = failed && options.dns === true && this.pooled
    let record = this.hosts.get(host)
    if (!record || options.fresh) {
      record = {
        lastCheckedAt: at,
        failingSince: null,
        passed: record?.passed ?? false,
        workspaces: record?.workspaces ?? new Map(),
      }
      this.hosts.set(host, record)
    }
    record.lastCheckedAt = at
    if (options.workspace !== undefined) record.workspaces.set(options.workspace, at)
    if (!failed) {
      record.failingSince = null
      record.passed = true
    } else if (!ignoredFailure || record.passed) {
      record.failingSince ??= at
    }
  }

  /**
   * Hosts checked at or after `since`, and of those, the ones whose failing
   * run started at or after `since` and still fails. In pooled mode each
   * failing host is credited to one workspace that checked it since then, and
   * each workspace is credited at most `BREAKER_MAX_HOSTS_PER_WORKSPACE`.
   */
  count(since: number): { checked: number; failing: number } {
    let checked = 0
    let failing = 0
    const credited = new Map<string, number>()
    for (const record of this.hosts.values()) {
      if (record.lastCheckedAt < since) continue
      checked++
      if (record.failingSince === null || record.failingSince < since) continue
      if (!this.pooled) {
        failing++
        continue
      }
      let best: string | null = null
      for (const [workspace, lastAt] of record.workspaces) {
        if (lastAt < since) continue
        const used = credited.get(workspace) ?? 0
        if (used >= BREAKER_MAX_HOSTS_PER_WORKSPACE) continue
        if (best === null || used < (credited.get(best) ?? 0)) best = workspace
      }
      if (best === null) continue
      credited.set(best, (credited.get(best) ?? 0) + 1)
      failing++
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
