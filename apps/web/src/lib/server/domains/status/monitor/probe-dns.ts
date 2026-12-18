/**
 * Outbound DNS probe for uptime checks: Up when a name resolves for a record
 * type (A, AAAA, CNAME, MX, TXT, NS), and, when an expected value is set,
 * when an answer equals it or contains it.
 *
 * The name is resolved by this server's system resolver, or by a resolver
 * the person names, which is an outbound target like any other:
 *
 * - A named resolver is an IP address, never a host name, checked against
 *   the address policy (`probe-address.ts`) and asked on port 53 only.
 * - With the system resolver, names that only resolve inside a network
 *   (`localhost`, `.local`, `.internal`, `.arpa`) are refused, so a check
 *   cannot read this server's own network's records. `localhost` is refused
 *   with any resolver. In pooled mode the system resolver also asks only for
 *   names of at least two labels under a public top-level domain, so no
 *   workspace can read the fleet's internal names.
 * - A and AAAA answers are held to the address policy too: a name that
 *   resolves to an address a probe may not reach is refused, and its answers
 *   are not shown. In pooled mode it reads exactly like a name with no
 *   records, so a check cannot tell an internal name from a missing one.
 * - One deadline (default 10 s) covers queueing and the lookup, which is
 *   cancelled when it passes; the process and per-target caps apply, the
 *   target being the named resolver or the name itself.
 *
 * Answers are compared as text: an address as written, a name in lower case
 * without its trailing dot, MX as "priority host", and a TXT record's
 * strings joined. A runtime that returns each of a TXT record's strings as a
 * record of its own (Bun does) shows them as separate answers, so `equals`
 * cannot match a TXT record longer than one string (255 bytes) there;
 * `contains` on a part of it still can. `equals` passes when any answer is
 * the expected value, `contains` when any answer contains it; names and
 * addresses are compared without regard to case, TXT exactly.
 */
import { Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'
import { e2eDnsResolverServer } from '@/lib/server/e2e-harness/monitors'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import {
  DNS_RECORD_TYPES,
  type DnsExpectedAnswer,
  type DnsRecordType,
} from '@/lib/shared/status-monitor-probe'
import { isProbeAddressAllowed, normalizeAddress } from './probe-address'
import type { ProbeResult } from './probe-client'
import {
  DEFAULT_PROBE_TIMEOUT_MS,
  MAX_PROBE_TIMEOUT_MS,
  ProbeFailure,
  type ProbeCause,
} from './probe-request'
import { bodyExcerpt, type ProbeSample } from './probe-sample'
import {
  DeadlineReached,
  errorCode,
  isProbeHostname,
  probeContext,
  raceSignal,
  type ProbeDeps,
} from './probe-target'

export type { DnsExpectedAnswer, DnsRecordType } from '@/lib/shared/status-monitor-probe'

export interface DnsProbeRequest {
  /** The name to resolve. */
  host: string
  recordType: DnsRecordType
  /** An IP address to ask instead of the system resolver. */
  resolver?: string | null
  expectedAnswer?: DnsExpectedAnswer | null
  timeoutMs?: number
}

/** At most this many answers are kept, each cut to `MAX_ANSWER_CHARS`. */
const MAX_ANSWERS = 20
const MAX_ANSWER_CHARS = 255

/** Names that only resolve inside a network, refused with the system resolver. */
const INTERNAL_SUFFIXES = ['local', 'internal', 'arpa']

/**
 * Top-level names that are reserved or used only inside networks, refused
 * with the system resolver in pooled mode.
 */
const PRIVATE_TLDS = new Set([
  ...INTERNAL_SUFFIXES,
  'localhost',
  'localdomain',
  'test',
  'example',
  'invalid',
  'onion',
  'lan',
  'home',
  'corp',
  'intranet',
  'private',
])

/** A public top-level name: letters only (or an IDN), and not reserved or internal. */
function hasPublicTld(name: string): boolean {
  const labels = name.split('.')
  if (labels.length < 2) return false
  const tld = labels[labels.length - 1]
  return (/^[a-z]{2,63}$/.test(tld) || /^xn--[a-z0-9-]{1,59}$/.test(tld)) && !PRIVATE_TLDS.has(tld)
}

function plainName(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '')
}

function isLocalhost(name: string): boolean {
  return name === 'localhost' || name.endsWith('.localhost')
}

/** What a DNS check's request gets wrong, before any network; null when fine. */
export function validateDnsRequest(
  request: DnsProbeRequest,
  pooled = isPooledTenancy()
): ProbeFailure | null {
  const name = plainName(request.host)
  if (!isProbeHostname(name) || isIP(name) !== 0) {
    return new ProbeFailure('invalid_request', 'host')
  }
  if (!(DNS_RECORD_TYPES as readonly string[]).includes(request.recordType)) {
    return new ProbeFailure('invalid_request', 'record_type')
  }
  const resolver = request.resolver?.trim()
  if (resolver && isIP(resolver.replace(/^\[|\]$/g, '')) === 0) {
    return new ProbeFailure('invalid_request', 'resolver')
  }
  if (isLocalhost(name)) return new ProbeFailure('blocked_address', 'internal_name')
  if (!resolver && INTERNAL_SUFFIXES.some((s) => name === s || name.endsWith(`.${s}`))) {
    return new ProbeFailure('blocked_address', 'internal_name')
  }
  if (!resolver && pooled && !hasPublicTld(name)) {
    return new ProbeFailure('blocked_address', 'internal_name')
  }
  return null
}

async function lookupRecords(
  resolver: Resolver,
  name: string,
  type: DnsRecordType
): Promise<string[]> {
  switch (type) {
    case 'A':
      return (await resolver.resolve4(name)).map(normalizeAddress)
    case 'AAAA':
      return (await resolver.resolve6(name)).map(normalizeAddress)
    case 'CNAME':
      return (await resolver.resolveCname(name)).map(plainName)
    case 'NS':
      return (await resolver.resolveNs(name)).map(plainName)
    case 'MX':
      return (await resolver.resolveMx(name)).map(
        // A null MX ("no mail here") has the root as its host.
        (mx) => `${mx.priority} ${plainName(mx.exchange) || '.'}`
      )
    case 'TXT':
      return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(''))
  }
}

/** Whether any answer matches the expected value. */
export function answerMatches(
  answers: readonly string[],
  type: DnsRecordType,
  expected: DnsExpectedAnswer
): boolean {
  const exact = type === 'TXT'
  const norm = (text: string) => {
    const trimmed = text.trim()
    if (exact) return trimmed
    const name = plainName(trimmed)
    return isIP(name) ? normalizeAddress(name) : name
  }
  const want = norm(expected.value)
  return answers.some((answer) => {
    const got = norm(answer)
    return expected.mode === 'equals' ? got === want : got.includes(want)
  })
}

/**
 * The cause for a lookup error. A name that does not exist and a name with
 * no records of the type both read "No records found": some runtimes report
 * both as ENOTFOUND, and the words are true of both.
 */
function causeOf(code: string | null): ProbeCause {
  switch (code) {
    case 'ENOTFOUND':
    case 'ENODATA':
      return 'dns_no_records'
    case 'ETIMEOUT':
      return 'timeout'
    default:
      return 'dns_server'
  }
}

/** Probe one name. Never throws: every failure becomes a result. */
export async function probeDns(
  request: DnsProbeRequest,
  deps: ProbeDeps = {}
): Promise<ProbeResult> {
  const startedAt = performance.now()
  const ctx = probeContext(deps)
  const pooled = isPooledTenancy()
  const name = plainName(request.host)
  const resolverAddress = request.resolver?.trim().replace(/^\[|\]$/g, '') || null
  const timeoutMs = Math.min(
    Math.max(request.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, 1),
    MAX_PROBE_TIMEOUT_MS
  )
  const deadline = new AbortController()
  const deadlineTimer = setTimeout(() => deadline.abort(new DeadlineReached()), timeoutMs)
  const releases: Array<() => void> = []
  let phase: 'queue' | 'dns' = 'queue'
  let dnsMs: number | null = null
  let answers: string[] = []

  const finish = (
    outcome: ProbeResult['outcome'],
    cause: ProbeCause | null,
    detail: string | null
  ): ProbeResult => {
    const totalMs = Math.round(performance.now() - startedAt)
    return {
      outcome,
      cause,
      detail,
      statusCode: null,
      statusLine: null,
      latencyMs: totalMs,
      certDaysLeft: null,
      certExpiresAt: null,
      redirects: 0,
      bodyTruncated: false,
      answers,
      timings: { dnsMs, connectMs: null, tlsMs: null, firstByteMs: null, totalMs },
      sample: dnsSample(request.recordType, name, resolverAddress, answers),
    }
  }

  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 })
  const cancel = () => resolver.cancel()
  deadline.signal.addEventListener('abort', cancel, { once: true })
  try {
    const invalid = validateDnsRequest(request, pooled)
    if (invalid) throw invalid

    let server: string | null = null
    if (resolverAddress) {
      const address = normalizeAddress(resolverAddress)
      // The e2e DNS stub is reached on loopback and nowhere else.
      const e2eServer = e2eDnsResolverServer(address)
      if (!e2eServer && !isProbeAddressAllowed(address, ctx.policy)) {
        throw new ProbeFailure('blocked_address', 'resolver')
      }
      server =
        e2eServer ??
        deps.resolverServer?.(address) ??
        (isIP(address) === 6 ? `[${address}]:53` : `${address}:53`)
      resolver.setServers([server])
    }

    releases.push(await ctx.limiter.acquire('host', resolverAddress ?? name, deadline.signal))
    // Last, so a probe queued behind a busy target never holds a process slot.
    releases.push(await ctx.limiter.acquire('process', '', deadline.signal))

    phase = 'dns'
    const started = performance.now()
    let found: string[]
    try {
      found = await raceSignal(lookupRecords(resolver, name, request.recordType), deadline.signal)
    } catch (error) {
      if (deadline.signal.aborted) throw error
      const code = errorCode(error)
      const cause = causeOf(code)
      // Pooled: no runtime-specific detail that could tell names apart.
      throw new ProbeFailure(cause, pooled && cause === 'dns_no_records' ? null : code)
    }
    dnsMs = Math.round(performance.now() - started)
    if (found.length === 0) throw new ProbeFailure('dns_no_records', null)
    if (
      (request.recordType === 'A' || request.recordType === 'AAAA') &&
      !found.every((address) => isProbeAddressAllowed(address, ctx.policy))
    ) {
      // Pooled: the same words as a missing name, so this is no existence oracle.
      throw pooled
        ? new ProbeFailure('dns_no_records', null)
        : new ProbeFailure('blocked_address', 'private')
    }
    answers = found.slice(0, MAX_ANSWERS).map((a) => a.slice(0, MAX_ANSWER_CHARS))

    const expected = request.expectedAnswer
    if (expected && expected.value.trim() && !answerMatches(found, request.recordType, expected)) {
      return finish('down', 'dns_mismatch', null)
    }
    return finish('up', null, null)
  } catch (error) {
    if (deadline.signal.aborted && !(error instanceof ProbeFailure)) {
      return phase === 'queue'
        ? finish('not_checked', 'busy', null)
        : finish('down', 'timeout', 'dns')
    }
    if (error instanceof ProbeFailure) return finish('down', error.cause, error.detail)
    return finish('down', 'dns_server', errorCode(error) ?? 'error')
  } finally {
    clearTimeout(deadlineTimer)
    deadline.signal.removeEventListener('abort', cancel)
    for (const release of releases) release()
  }
}

function dnsSample(
  type: DnsRecordType,
  name: string,
  resolver: string | null,
  answers: readonly string[]
): ProbeSample {
  return {
    method: 'DNS',
    url: resolver ? `${type} ${name} @${resolver}` : `${type} ${name}`,
    statusLine: null,
    headers: {},
    bodyExcerpt: bodyExcerpt(answers.join('\n')),
  }
}
