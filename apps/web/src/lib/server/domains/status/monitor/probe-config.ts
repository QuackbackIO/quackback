/**
 * Operator settings for uptime probes, read from the environment.
 *
 * - `QUACKBACK_MONITOR_PRIVATE_CIDRS`: private ranges probes may reach. Unset
 *   means RFC 1918 plus unique local IPv6 on a single workspace install and
 *   nothing in pooled mode. Set but empty (or `none`) means nothing.
 * - `QUACKBACK_MONITOR_EGRESS_IPS`: the addresses probes leave from, published
 *   at `GET /api/v1/status/monitor-ips` so targets can allow them.
 * - `QUACKBACK_MONITOR_ABUSE_CONTACT`: the contact in the probe User-Agent,
 *   falling back to `BASE_URL`.
 * - `QUACKBACK_MONITOR_MAX_IN_FLIGHT` / `QUACKBACK_MONITOR_MAX_PER_TARGET`:
 *   concurrency caps per process and per target host and address.
 *
 * Read straight from `process.env` rather than through `config.ts`, whose
 * helper turns an empty value into unset; for the private ranges that would
 * silently turn "allow nothing" into the default.
 */
import { networkInterfaces } from 'node:os'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { parseCidrList, parseCidr, type Cidr } from './probe-address'

type Env = Record<string, string | undefined>

const DEFAULT_PRIVATE_CIDRS = '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7'

export function monitorPrivateCidrs(env: Env = process.env): Cidr[] {
  const raw = env.QUACKBACK_MONITOR_PRIVATE_CIDRS
  if (raw === undefined) {
    return isPooledTenancy(env) ? [] : parseCidrList(DEFAULT_PRIVATE_CIDRS)
  }
  return parseCidrList(raw)
}

export function monitorEgressIps(env: Env = process.env): string[] {
  const out: string[] = []
  for (const entry of (env.QUACKBACK_MONITOR_EGRESS_IPS ?? '').split(',')) {
    const text = entry.trim()
    if (text && parseCidr(text) && !out.includes(text)) out.push(text)
  }
  return out
}

export function monitorUserAgent(env: Env = process.env): string {
  const raw = env.QUACKBACK_MONITOR_ABUSE_CONTACT || env.BASE_URL || ''
  // Control characters would break the header; parentheses would end the comment.
  const contact = [...raw]
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code > 0x1f && code !== 0x7f && ch !== '(' && ch !== ')'
    })
    .join('')
    .trim()
  return contact
    ? `Mozilla/5.0 (compatible; QuackbackMonitor/1.0; +${contact})`
    : 'Mozilla/5.0 (compatible; QuackbackMonitor/1.0)'
}

/**
 * System host name lookups in flight at once. The runtime runs them on a
 * small thread pool it shares with file and crypto work, and a lookup that
 * hangs holds its thread until the system resolver gives up.
 */
export const DEFAULT_MAX_LOOKUPS = 2

export interface MonitorConcurrency {
  perProcess: number
  perHost: number
  perAddress: number
  /** Default `DEFAULT_MAX_LOOKUPS`. */
  lookups?: number
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback
  const n = Number(raw.trim())
  return n > 0 ? n : fallback
}

export function monitorConcurrency(env: Env = process.env): MonitorConcurrency {
  const perTarget = positiveInt(env.QUACKBACK_MONITOR_MAX_PER_TARGET, 2)
  return {
    perProcess: positiveInt(env.QUACKBACK_MONITOR_MAX_IN_FLIGHT, 100),
    perHost: perTarget,
    perAddress: perTarget,
    lookups: positiveInt(env.QUACKBACK_MONITOR_MAX_LOOKUPS, DEFAULT_MAX_LOOKUPS),
  }
}

/** Addresses of this machine's network interfaces, which probes never reach. */
export function ownInterfaceAddresses(): Set<string> {
  const out = new Set<string>()
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) out.add(entry.address)
  }
  return out
}
