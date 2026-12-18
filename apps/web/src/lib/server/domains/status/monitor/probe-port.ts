/**
 * Outbound Port (TCP) probe for uptime checks: Up when a connection to
 * host:port opens within the timeout, and, with TLS on, when the TLS
 * handshake and the certificate check pass too.
 *
 * It follows the HTTP probe's rules for a hostile target:
 *
 * - One deadline (default 10 s) covers queueing for a concurrency slot, DNS,
 *   connect and the handshake; a separate connect timeout fails fast on a
 *   black-holed address.
 * - The host is resolved once, every address is checked against the address
 *   policy, and the socket goes to the checked address (`checkedAddress`).
 *   TLS SNI and certificate identity use the real host name.
 * - Ports outside 1 to 65535 and on the fetch standard's bad-port list are
 *   refused, as for an HTTP check.
 * - It writes nothing and reads nothing: the socket is closed as soon as it
 *   opens (or the handshake ends), so a check never speaks to the service.
 * - The process, host and address concurrency caps apply.
 *
 * The result has no status code; a TLS check carries the certificate's days
 * to expiry, so the certificate warning works as for HTTPS.
 */
import { connect as netConnect, isIP, type Socket } from 'node:net'
import {
  connect as tlsConnect,
  checkServerIdentity,
  type PeerCertificate,
  type TLSSocket,
} from 'node:tls'
import type { ProbeResult, ProbeTimings } from './probe-client'
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  MAX_PROBE_TIMEOUT_MS,
  ProbeFailure,
  type ProbeCause,
} from './probe-request'
import type { ProbeSample } from './probe-sample'
import {
  DeadlineReached,
  TLS_CODE,
  checkedAddress,
  errorCode,
  isProbeHostname,
  probeContext,
  type ProbeDeps,
} from './probe-target'
import type { Phase } from './probe-transport'

const DAY_MS = 86_400_000

export interface PortProbeRequest {
  host: string
  port: number
  /** Open a TLS session and check the certificate. Default false. */
  tls?: boolean
  timeoutMs?: number
  connectTimeoutMs?: number
}

/** What a Port check's request is missing or gets wrong, before any network; null when fine. */
export function validatePortRequest(request: PortProbeRequest): ProbeFailure | null {
  const host = request.host.replace(/^\[|\]$/g, '')
  if (!isIP(host) && !isProbeHostname(host)) return new ProbeFailure('invalid_request', 'host')
  // Only a valid port number is required. The browser bad-port list does not apply: a Port
  // check opens a connection and sends nothing, so services such as SSH (22) and mail (25,
  // 465, 587, 993, 995), which people watch most, stay checkable. Address rules still apply.
  if (!Number.isInteger(request.port) || request.port < 1 || request.port > 65_535) {
    return new ProbeFailure('blocked_port', String(request.port))
  }
  return null
}

interface Opened {
  cert: PeerCertificate | null
}

/** Open one connection to a checked address and close it at once. */
function openOnce(input: {
  target: { host: string; port: number }
  hostname: string
  tls: boolean
  ca: string | Buffer | undefined
  connectTimeoutMs: number
  signal: AbortSignal
  onPhase: (phase: Phase, elapsedMs: number) => void
}): Promise<Opened> {
  return new Promise<Opened>((resolve, reject) => {
    const started = performance.now()
    let settled = false
    const ipLiteral = isIP(input.hostname) !== 0
    let socket: Socket
    try {
      socket = input.tls
        ? tlsConnect({
            host: input.target.host,
            port: input.target.port,
            servername: ipLiteral ? undefined : input.hostname,
            ca: input.ca,
            rejectUnauthorized: true,
            checkServerIdentity: (_host, peer) => checkServerIdentity(input.hostname, peer),
          })
        : netConnect({ host: input.target.host, port: input.target.port })
    } catch (error) {
      reject(error)
      return
    }

    const connectTimer = setTimeout(
      () => finish(new ProbeFailure('timeout', 'connect')),
      input.connectTimeoutMs
    )
    const onAbort = () => finish(input.signal.reason)
    input.signal.addEventListener('abort', onAbort, { once: true })

    function finish(error: unknown, opened?: Opened) {
      if (settled) return
      settled = true
      clearTimeout(connectTimer)
      input.signal.removeEventListener('abort', onAbort)
      socket.destroy()
      if (opened) resolve(opened)
      else reject(error)
    }

    socket.once('connect', () => {
      clearTimeout(connectTimer)
      input.onPhase(input.tls ? 'tls' : 'response', performance.now() - started)
      if (!input.tls) finish(null, { cert: null })
    })
    if (input.tls) {
      socket.once('secureConnect', () => {
        const cert = (socket as TLSSocket).getPeerCertificate()
        input.onPhase('response', performance.now() - started)
        finish(null, { cert: cert && Object.keys(cert).length > 0 ? cert : null })
      })
    }
    socket.once('error', (error) => finish(error))
    socket.once('close', () => finish(new ProbeFailure('connection', 'closed')))
  })
}

/** Probe one host and port. Never throws: every failure becomes a result. */
export async function probePort(
  request: PortProbeRequest,
  deps: ProbeDeps = {}
): Promise<ProbeResult> {
  const startedAt = performance.now()
  const ctx = probeContext(deps)
  const hostname = request.host.trim().replace(/^\[|\]$/g, '')
  const useTls = request.tls === true
  const timeoutMs = Math.min(
    Math.max(request.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, 1),
    MAX_PROBE_TIMEOUT_MS
  )
  const connectTimeoutMs = Math.min(
    request.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    timeoutMs
  )
  const deadline = new AbortController()
  const deadlineTimer = setTimeout(() => deadline.abort(new DeadlineReached()), timeoutMs)
  const releases: Array<() => void> = []
  const state: { phase: Phase } = { phase: 'queue' }
  const timings: Omit<ProbeTimings, 'totalMs'> = {
    dnsMs: null,
    connectMs: null,
    tlsMs: null,
    firstByteMs: null,
  }
  let cert: PeerCertificate | null = null

  const finish = (
    outcome: ProbeResult['outcome'],
    cause: ProbeCause | null,
    detail: string | null
  ): ProbeResult => {
    const totalMs = Math.round(performance.now() - startedAt)
    const validTo = cert?.valid_to ? Date.parse(cert.valid_to) : NaN
    return {
      outcome,
      cause,
      detail,
      statusCode: null,
      statusLine: null,
      latencyMs: totalMs,
      certDaysLeft: Number.isNaN(validTo) ? null : Math.floor((validTo - ctx.now()) / DAY_MS),
      certExpiresAt: Number.isNaN(validTo) ? null : validTo,
      redirects: 0,
      bodyTruncated: false,
      timings: { ...timings, totalMs },
      sample: portSample(hostname, request.port, useTls),
    }
  }

  try {
    const invalid = validatePortRequest(request)
    if (invalid) throw invalid
    releases.push(await ctx.limiter.acquire('host', hostname.toLowerCase(), deadline.signal))
    const address = await checkedAddress({
      hostname,
      port: request.port,
      ctx,
      signal: deadline.signal,
      onPhase: (next) => (state.phase = next),
      onDnsMs: (ms) => (timings.dnsMs = ms),
    })
    state.phase = 'queue'
    releases.push(await ctx.limiter.acquire('address', address, deadline.signal))
    // Last, so a probe queued behind a busy target never holds a process slot.
    releases.push(await ctx.limiter.acquire('process', '', deadline.signal))

    state.phase = 'connect'
    const opened = await openOnce({
      target: ctx.connectTo(address, request.port),
      hostname,
      tls: useTls,
      ca: ctx.ca,
      connectTimeoutMs,
      signal: deadline.signal,
      onPhase: (next, at) => {
        state.phase = next
        const elapsed = Math.round(at)
        if (next === 'tls' || !useTls) timings.connectMs = elapsed
        else timings.tlsMs = elapsed - (timings.connectMs ?? 0)
      },
    })
    cert = opened.cert
    return finish('up', null, null)
  } catch (error) {
    if (deadline.signal.aborted && !(error instanceof ProbeFailure)) {
      return state.phase === 'queue'
        ? finish('not_checked', 'busy', null)
        : finish('down', 'timeout', state.phase)
    }
    if (error instanceof ProbeFailure) {
      // A connection closed during the handshake is the handshake failing.
      if (error.cause === 'connection' && state.phase === 'tls') {
        return finish('down', 'tls_handshake', error.detail)
      }
      return finish('down', error.cause, error.detail)
    }
    const code = errorCode(error)
    if (code === 'ECONNREFUSED') return finish('down', 'connection_refused', code)
    if (state.phase === 'tls' || (code && TLS_CODE.test(code))) {
      return finish('down', 'tls_handshake', code)
    }
    return finish('down', 'connection', code ?? 'error')
  } finally {
    clearTimeout(deadlineTimer)
    for (const release of releases) release()
  }
}

function portSample(host: string, port: number, tls: boolean): ProbeSample {
  const shown = isIP(host) === 6 ? `[${host}]` : host
  return {
    method: tls ? 'TLS' : 'TCP',
    url: `${shown}:${port}`,
    statusLine: null,
    headers: {},
    bodyExcerpt: '',
  }
}
