/**
 * Outbound HTTP(S) probe for uptime checks.
 *
 * A probe fetches a URL a workspace admin typed in, from inside our network,
 * so every step treats the target as hostile:
 *
 * - One deadline (default 10 s) covers queueing for a concurrency slot, DNS,
 *   connect, TLS, every redirect hop and the body. A separate connect timeout
 *   fails fast on a black-holed address.
 * - Every resolved address is checked against the address policy
 *   (`probe-address.ts`) and the connection is pinned to the checked address;
 *   the host name is never resolved a second time for the same hop. TLS SNI
 *   and certificate identity use the real host name.
 * - At most 3 redirects are followed. Each hop is re-checked from scratch
 *   (scheme, userinfo, port, DNS, address). Once a hop changes origin,
 *   `Authorization`, `Cookie`, `Proxy-Authorization` and every header marked
 *   secret are dropped for the rest of the chain. 303 (and 301/302 after a
 *   POST) becomes a GET without a body.
 * - Only GET, HEAD and POST; ports on the fetch standard's bad-port list are
 *   refused; the request body and the response body read are capped; the
 *   User-Agent identifies the monitor and cannot be overridden.
 *
 * The result says up or down with a root cause, and carries timings, the
 * certificate's days to expiry and a sample (`probe-sample.ts`) that never
 * holds request headers.
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isE2eMonitorTarget } from '@/lib/server/e2e-harness/monitors'
import { isLoopbackAddress } from '@/lib/server/e2e-harness/webhook-sink'
import { isProbeAddressAllowed, normalizeAddress, type Cidr } from './probe-address'
import { monitorPrivateCidrs, monitorUserAgent, ownInterfaceAddresses } from './probe-config'
import { getProbeLimiter, type ProbeLimiter } from './probe-limiter'
import {
  BODY_HEADERS,
  CREDENTIAL_HEADERS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PROBE_TIMEOUT_MS,
  MAX_PROBE_TIMEOUT_MS,
  MAX_REDIRECTS,
  REDIRECT_STATUSES,
  ProbeFailure,
  checkHopUrl,
  matchesExpectation,
  validateRequest,
  type ProbeCause,
  type ProbeHeader,
  type ProbeMethod,
  type ProbeRequest,
} from './probe-request'
import { buildProbeSample, type ProbeSample } from './probe-sample'
import { sendOnce, type HopResponse, type Phase } from './probe-transport'

export type {
  ProbeCause,
  ProbeHeader,
  ProbeKeyword,
  ProbeMethod,
  ProbeRequest,
  StatusExpectation,
} from './probe-request'

const DAY_MS = 86_400_000

export interface ProbeTimings {
  dnsMs: number | null
  connectMs: number | null
  tlsMs: number | null
  firstByteMs: number | null
  totalMs: number
}

export interface ProbeResult {
  /** `not_checked` means the probe never reached the target through no fault of its own. */
  outcome: 'up' | 'down' | 'not_checked'
  cause: ProbeCause | null
  /** A short machine-readable detail: the timed-out phase or an error code. */
  detail: string | null
  statusCode: number | null
  statusLine: string | null
  latencyMs: number
  certDaysLeft: number | null
  /** When the certificate expires (epoch ms); null without one. */
  certExpiresAt?: number | null
  redirects: number
  bodyTruncated: boolean
  timings: ProbeTimings
  sample: ProbeSample
}

export interface ProbeDeps {
  /** DNS resolution. Default `dns.lookup` with `all: true`. */
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>
  /**
   * Where to open the socket for a checked address. Default: that address.
   * Tests carry checked addresses to local servers through it.
   */
  connectTo?: (address: string, port: number) => { host: string; port: number }
  /** Extra trusted CA certificates (tests only). */
  ca?: string | Buffer
  now?: () => number
  limiter?: ProbeLimiter
  privateCidrs?: readonly Cidr[]
  ownAddresses?: ReadonlySet<string>
  userAgent?: string
}

class DeadlineReached extends Error {}

const defaultResolve = (host: string) => lookup(host, { all: true, verbatim: true })

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function errorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

const TLS_CODE = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_)/

/** Probe one URL. Never throws: every failure becomes a result. */
export async function probeHttp(request: ProbeRequest, deps: ProbeDeps = {}): Promise<ProbeResult> {
  const startedAt = performance.now()
  const now = deps.now ?? Date.now
  const resolve = deps.resolve ?? defaultResolve
  const connectTo = deps.connectTo ?? ((address: string, port: number) => ({ host: address, port }))
  const limiter = deps.limiter ?? getProbeLimiter()
  const policy = {
    privateCidrs: deps.privateCidrs ?? monitorPrivateCidrs(),
    ownAddresses: deps.ownAddresses ?? ownInterfaceAddresses(),
  }
  const userAgent = deps.userAgent ?? monitorUserAgent()
  const timeoutMs = Math.min(
    Math.max(request.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, 1),
    MAX_PROBE_TIMEOUT_MS
  )
  const connectTimeoutMs = Math.min(
    request.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    timeoutMs
  )
  const maxBodyBytes = Math.max(request.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES, 0)
  const expected = request.expectedStatus?.length ? request.expectedStatus : ['2xx' as const]

  const deadline = new AbortController()
  const deadlineTimer = setTimeout(() => deadline.abort(new DeadlineReached()), timeoutMs)
  const releases: Array<() => void> = []

  // An object, so the phase set from callbacks is not narrowed away.
  const state: { phase: Phase } = { phase: 'queue' }
  let method: ProbeMethod = request.method ?? 'GET'
  let body = request.body
  let currentUrl = request.url
  let redirects = 0
  let response: HopResponse | null = null
  const timings: Omit<ProbeTimings, 'totalMs'> = {
    dnsMs: null,
    connectMs: null,
    tlsMs: null,
    firstByteMs: null,
  }
  const secrets = (request.headers ?? [])
    .filter((h) => h.secret || CREDENTIAL_HEADERS.has(h.name.toLowerCase()))
    .map((h) => h.value)

  const finish = (
    outcome: ProbeResult['outcome'],
    cause: ProbeCause | null,
    detail: string | null
  ): ProbeResult => {
    const totalMs = Math.round(performance.now() - startedAt)
    const validTo = response?.cert?.valid_to ? Date.parse(response.cert.valid_to) : NaN
    return {
      outcome,
      cause,
      detail,
      statusCode: response?.statusCode ?? null,
      statusLine: response?.statusLine ?? null,
      latencyMs: totalMs,
      certDaysLeft: Number.isNaN(validTo) ? null : Math.floor((validTo - now()) / DAY_MS),
      certExpiresAt: Number.isNaN(validTo) ? null : validTo,
      redirects,
      bodyTruncated: response?.truncated ?? false,
      timings: { ...timings, totalMs },
      sample: buildProbeSample({
        method,
        url: currentUrl,
        statusLine: response?.statusLine ?? null,
        responseHeaders: response?.headers ?? {},
        body: response?.body ?? null,
        secrets,
      }),
    }
  }

  try {
    const invalid = validateRequest(request)
    if (invalid) throw invalid
    let url = checkHopUrl(request.url, undefined, 'invalid_url')
    currentUrl = url.toString()

    releases.push(await limiter.acquire('process', '', deadline.signal))

    let headers = new Map<string, ProbeHeader>()
    for (const header of request.headers ?? []) headers.set(header.name.toLowerCase(), header)
    const visited = new Set<string>([url.toString()])

    for (;;) {
      response = null
      timings.dnsMs = timings.connectMs = timings.tlsMs = timings.firstByteMs = null
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const isHttps = url.protocol === 'https:'
      const port = Number(url.port || (isHttps ? 443 : 80))

      state.phase = 'queue'
      const releaseHost = await limiter.acquire('host', hostname.toLowerCase(), deadline.signal)
      releases.push(releaseHost)

      // Resolve once and check every address; the connection goes to the first.
      // The e2e fake target is reached on loopback and nowhere else.
      const allowed = isE2eMonitorTarget(url)
        ? (addr: string) => isLoopbackAddress(normalizeAddress(addr))
        : (addr: string) => isProbeAddressAllowed(addr, policy)
      let address: string
      if (isIP(hostname)) {
        address = normalizeAddress(hostname)
        if (!allowed(address)) {
          throw new ProbeFailure('blocked_address', 'private')
        }
      } else {
        state.phase = 'dns'
        const dnsStarted = performance.now()
        let addresses: Array<{ address: string; family: number }>
        try {
          addresses = await raceSignal(resolve(hostname), deadline.signal)
        } catch (error) {
          if (deadline.signal.aborted) throw error
          throw new ProbeFailure('dns', errorCode(error) ?? 'lookup')
        }
        timings.dnsMs = Math.round(performance.now() - dnsStarted)
        if (addresses.length === 0) throw new ProbeFailure('dns', 'no_address')
        if (!addresses.every((entry) => allowed(entry.address))) {
          throw new ProbeFailure('blocked_address', 'private')
        }
        address = normalizeAddress(addresses[0].address)
      }

      state.phase = 'queue'
      const releaseAddress = await limiter.acquire('address', address, deadline.signal)
      releases.push(releaseAddress)

      const following = request.followRedirects !== false
      state.phase = 'connect'
      response = await sendOnce({
        url,
        hostname,
        isHttps,
        target: connectTo(address, port),
        method,
        headers: [...headers.values()],
        body,
        userAgent,
        ca: deps.ca,
        connectTimeoutMs,
        maxBodyBytes,
        signal: deadline.signal,
        wantBody: (status) => !(following && REDIRECT_STATUSES.has(status)),
        onPhase: (next, at) => {
          state.phase = next
          const elapsed = Math.round(at)
          if (next === 'tls' || (next === 'response' && !isHttps)) timings.connectMs = elapsed
          else if (next === 'response') timings.tlsMs = elapsed - (timings.connectMs ?? 0)
          else if (next === 'body') timings.firstByteMs = elapsed
        },
      })
      releaseHost()
      releaseAddress()

      if (!following || !REDIRECT_STATUSES.has(response.statusCode)) break

      const location = response.headers.location
      if (!location) break
      if (redirects >= MAX_REDIRECTS) throw new ProbeFailure('too_many_redirects', null)
      const next = checkHopUrl(location, url, 'bad_redirect')
      if (visited.has(next.toString())) throw new ProbeFailure('redirect_loop', null)
      visited.add(next.toString())
      redirects++

      if (next.origin !== url.origin) {
        headers = new Map(
          [...headers].filter(([name, header]) => !header.secret && !CREDENTIAL_HEADERS.has(name))
        )
      }
      const status = response.statusCode
      if (
        (status === 303 && method !== 'HEAD') ||
        ((status === 301 || status === 302) && method === 'POST')
      ) {
        method = 'GET'
        body = undefined
        headers = new Map([...headers].filter(([name]) => !BODY_HEADERS.has(name)))
      }
      url = next
      currentUrl = url.toString()
    }

    if (!matchesExpectation(response.statusCode, expected)) {
      return finish('down', 'status_code', String(response.statusCode))
    }
    if (request.keyword) {
      const haystack = response.body?.toString('utf8') ?? ''
      const needle = request.keyword.text
      const found = request.keyword.caseInsensitive
        ? haystack.toLowerCase().includes(needle.toLowerCase())
        : haystack.includes(needle)
      if (request.keyword.mode === 'present' && !found) {
        return finish('down', 'keyword_missing', null)
      }
      if (request.keyword.mode === 'absent' && found) return finish('down', 'keyword_present', null)
    }
    return finish('up', null, null)
  } catch (error) {
    if (deadline.signal.aborted && !(error instanceof ProbeFailure)) {
      return state.phase === 'queue'
        ? finish('not_checked', 'busy', null)
        : finish('down', 'timeout', state.phase)
    }
    if (error instanceof ProbeFailure) return finish('down', error.cause, error.detail)
    const code = errorCode(error)
    if (code === 'ECONNREFUSED') return finish('down', 'connection_refused', code)
    if (state.phase === 'tls' || (code && TLS_CODE.test(code))) return finish('down', 'tls', code)
    if (code === 'ERR_INVALID_CHAR' || code === 'ERR_INVALID_HTTP_TOKEN') {
      return finish('down', 'invalid_request', 'header')
    }
    return finish('down', 'connection', code ?? 'error')
  } finally {
    clearTimeout(deadlineTimer)
    for (const release of releases) release()
  }
}
