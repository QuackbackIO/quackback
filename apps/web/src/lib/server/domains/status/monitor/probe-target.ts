/**
 * What every probe type shares on its way to a target: the dependencies a
 * test can replace, the one deadline, and the step that turns a host name
 * into the single address the probe may connect to.
 *
 * `checkedAddress` resolves a host once, checks every address it resolves to
 * against the address policy (`probe-address.ts`) and returns the first; the
 * caller connects only to that address, so the name is never resolved a
 * second time and a rebinding answer cannot slip a private address in. An IP
 * literal is checked as it is. Lookups wait for a lookup slot (`probe-limiter.ts`)
 * within the probe's deadline. The e2e fake target is reached on loopback and
 * nowhere else, and only while the e2e harness gate is open.
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isE2eMonitorHost } from '@/lib/server/e2e-harness/monitors'
import { isLoopbackAddress } from '@/lib/server/e2e-harness/webhook-sink'
import { isProbeAddressAllowed, normalizeAddress, type Cidr } from './probe-address'
import { monitorPrivateCidrs, monitorUserAgent, ownInterfaceAddresses } from './probe-config'
import { getProbeLimiter, type ProbeLimiter } from './probe-limiter'
import { ProbeFailure } from './probe-request'
import type { Phase } from './probe-transport'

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
  /**
   * The `host:port` a DNS check sends its queries to for a checked resolver
   * address. Default: that address on port 53. Tests point it at a local stub.
   */
  resolverServer?: (address: string) => string
}

export interface ProbeContext {
  resolve: NonNullable<ProbeDeps['resolve']>
  connectTo: NonNullable<ProbeDeps['connectTo']>
  limiter: ProbeLimiter
  policy: { privateCidrs: readonly Cidr[]; ownAddresses: ReadonlySet<string> }
  userAgent: string
  now: () => number
  ca: string | Buffer | undefined
}

const defaultResolve = (host: string) => lookup(host, { all: true, verbatim: true })

export function probeContext(deps: ProbeDeps): ProbeContext {
  return {
    resolve: deps.resolve ?? defaultResolve,
    connectTo: deps.connectTo ?? ((address, port) => ({ host: address, port })),
    limiter: deps.limiter ?? getProbeLimiter(),
    policy: {
      privateCidrs: deps.privateCidrs ?? monitorPrivateCidrs(),
      ownAddresses: deps.ownAddresses ?? ownInterfaceAddresses(),
    },
    userAgent: deps.userAgent ?? monitorUserAgent(),
    now: deps.now ?? Date.now,
    ca: deps.ca,
  }
}

/** Aborts the probe when its one deadline passes. */
export class DeadlineReached extends Error {}

export function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

export function errorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

/** TLS error codes from the handshake or certificate check. */
export const TLS_CODE = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_)/

const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/i

/**
 * A host name a person may type for a Port or DNS check: letters, digits,
 * hyphens and underscores in dot-separated labels, at most 253 characters, a
 * trailing dot allowed. IP literals are not host names (see `isIP`).
 */
export function isProbeHostname(host: string): boolean {
  const name = host.replace(/\.$/, '')
  if (name.length === 0 || name.length > 253) return false
  return name.split('.').every((label) => LABEL.test(label))
}

/** Whether a probe may connect to `address` when checking `hostname` on `port`. */
export function addressAllowedFor(
  hostname: string,
  port: number,
  policy: ProbeContext['policy']
): (address: string) => boolean {
  return isE2eMonitorHost(hostname, port)
    ? (addr) => isLoopbackAddress(normalizeAddress(addr))
    : (addr) => isProbeAddressAllowed(addr, policy)
}

/**
 * The one address to connect to for `hostname`: resolved once, every
 * address checked. Throws a `ProbeFailure` (`dns`, `blocked_address`), or
 * the deadline's reason when it passes during the lookup.
 */
export async function checkedAddress(input: {
  hostname: string
  port: number
  ctx: ProbeContext
  signal: AbortSignal
  onPhase: (phase: Phase) => void
  onDnsMs: (ms: number) => void
}): Promise<string> {
  const { hostname, port, ctx, signal } = input
  const allowed = addressAllowedFor(hostname, port, ctx.policy)
  if (isIP(hostname)) {
    const address = normalizeAddress(hostname)
    if (!allowed(address)) throw new ProbeFailure('blocked_address', 'private')
    return address
  }
  // A lookup slot is held until the lookup itself returns, not until the
  // deadline: the lookup cannot be cancelled and keeps its thread meanwhile.
  input.onPhase('queue')
  const releaseLookup = await ctx.limiter.acquire('lookup', '', signal)
  input.onPhase('dns')
  const started = performance.now()
  let addresses: Array<{ address: string; family: number }>
  try {
    const lookup = Promise.resolve()
      .then(() => ctx.resolve(hostname))
      .finally(releaseLookup)
    addresses = await raceSignal(lookup, signal)
  } catch (error) {
    if (signal.aborted) throw error
    throw new ProbeFailure('dns', errorCode(error) ?? 'lookup')
  }
  input.onDnsMs(Math.round(performance.now() - started))
  if (addresses.length === 0) throw new ProbeFailure('dns', 'no_address')
  if (!addresses.every((entry) => allowed(entry.address))) {
    throw new ProbeFailure('blocked_address', 'private')
  }
  return normalizeAddress(addresses[0].address)
}
