/**
 * Address policy for uptime probes.
 *
 * The probe client resolves a target, checks every address against this
 * policy and connects only to a checked address. The policy has two layers:
 *
 * 1. Addresses that are never probed, whatever the operator allows: loopback,
 *    unspecified, link-local (which holds the instance metadata address
 *    169.254.169.254), the other instance metadata addresses, multicast and
 *    reserved space, tunnelled IPv6 forms that embed an IPv4 address, and the
 *    addresses of this instance's own network interfaces.
 * 2. Every other private range (`isPrivateAddress`) is refused unless the
 *    operator lists it in `QUACKBACK_MONITOR_PRIVATE_CIDRS`.
 *
 * IPv4-mapped IPv6 addresses are judged as the IPv4 address they carry.
 * Anything that is not an IP address is refused.
 */
import { isIP } from 'node:net'
import { isPrivateAddress, parseIpv4, parseIpv6 } from '@/lib/server/content/ssrf-guard'

export interface Cidr {
  /** Canonical text, `addr/prefix`. */
  text: string
  family: 4 | 6
  base: bigint
  prefix: number
}

export interface ProbeAddressPolicy {
  /** Private ranges the operator allows probes to reach. */
  privateCidrs: readonly Cidr[]
  /** This instance's own interface addresses. */
  ownAddresses: ReadonlySet<string>
}

/** Ranges refused even when an allowlist entry covers them. */
const NEVER_V4 = [
  '0.0.0.0/8', // this network, unspecified
  '127.0.0.0/8', // loopback
  '169.254.0.0/16', // link-local, instance metadata
  '168.63.129.16/32', // instance host endpoint
  '224.0.0.0/4', // multicast
  '240.0.0.0/4', // reserved and broadcast
].map(mustParseCidr)

const NEVER_V6 = [
  '::/96', // unspecified, loopback, IPv4-compatible
  '::ffff:0:0/96', // mapped (judged after unwrapping; kept as a backstop)
  '::ffff:0:0:0/96', // IPv4-translated (SIIT), embeds an IPv4 address
  'fe80::/10', // link-local
  'fec0::/10', // site-local
  'ff00::/8', // multicast
  'fd00:ec2::254/128', // instance metadata
  '64:ff9b::/32', // NAT64, embeds an IPv4 address
  '2002::/16', // 6to4, embeds an IPv4 address
  '2001::/32', // Teredo, tunnels an IPv4 address
].map(mustParseCidr)

function mustParseCidr(text: string): Cidr {
  const cidr = parseCidr(text)
  if (!cidr) throw new Error(`invalid built-in range ${text}`)
  return cidr
}

function addressToBigint(addr: string): { family: 4 | 6; value: bigint } | null {
  const family = isIP(addr)
  if (family === 4) {
    const v4 = parseIpv4(addr)
    return v4 === null ? null : { family: 4, value: BigInt(v4) }
  }
  if (family === 6) {
    const hextets = parseIpv6(addr)
    if (!hextets) return null
    let value = 0n
    for (const h of hextets) value = (value << 16n) | BigInt(h)
    return { family: 6, value }
  }
  return null
}

function bigintToText(family: 4 | 6, value: bigint): string {
  if (family === 4) {
    return [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 0xffn)).join('.')
  }
  const hextets: string[] = []
  for (let shift = 112n; shift >= 0n; shift -= 16n) {
    hextets.push(((value >> shift) & 0xffffn).toString(16))
  }
  return hextets.join(':')
}

function maskFor(family: 4 | 6, prefix: number): bigint {
  const width = BigInt(family === 4 ? 32 : 128)
  if (prefix === 0) return 0n
  return ((1n << BigInt(prefix)) - 1n) << (width - BigInt(prefix))
}

/** Parse `addr/prefix` (or a bare address) into a range, or null when malformed. */
export function parseCidr(text: string): Cidr | null {
  const trimmed = text.trim()
  const slash = trimmed.indexOf('/')
  const addrText = slash === -1 ? trimmed : trimmed.slice(0, slash)
  const parsed = addressToBigint(addrText)
  if (!parsed) return null
  const max = parsed.family === 4 ? 32 : 128
  let prefix = max
  if (slash !== -1) {
    const prefixText = trimmed.slice(slash + 1)
    if (!/^\d{1,3}$/.test(prefixText)) return null
    prefix = Number(prefixText)
    if (prefix > max) return null
  }
  const base = parsed.value & maskFor(parsed.family, prefix)
  return {
    text: `${addrText}/${prefix}`,
    family: parsed.family,
    base,
    prefix,
  }
}

/**
 * Parse a comma separated list of ranges. A malformed entry is dropped, never
 * read as something wider, so a typo can only allow less.
 */
export function parseCidrList(raw: string): Cidr[] {
  const out: Cidr[] = []
  for (const entry of raw.split(',')) {
    if (!entry.trim()) continue
    const cidr = parseCidr(entry)
    if (cidr) out.push(cidr)
  }
  return out
}

/** Strip brackets and a zone, and unwrap an IPv4-mapped IPv6 address. */
export function normalizeAddress(addr: string): string {
  let text = addr.trim()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)
  if (isIP(text) !== 6) return text
  const hextets = parseIpv6(text)
  if (!hextets) return text
  if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) {
    return bigintToText(4, (BigInt(hextets[6]) << 16n) | BigInt(hextets[7]))
  }
  return text.toLowerCase()
}

function inRange(parsed: { family: 4 | 6; value: bigint }, cidr: Cidr): boolean {
  return (
    parsed.family === cidr.family &&
    (parsed.value & maskFor(cidr.family, cidr.prefix)) === cidr.base
  )
}

/** May a probe connect to this resolved address? */
export function isProbeAddressAllowed(addr: string, policy: ProbeAddressPolicy): boolean {
  const normalized = normalizeAddress(addr)
  const parsed = addressToBigint(normalized)
  if (!parsed) return false
  const never = parsed.family === 4 ? NEVER_V4 : NEVER_V6
  if (never.some((cidr) => inRange(parsed, cidr))) return false
  for (const own of policy.ownAddresses) {
    const ownParsed = addressToBigint(normalizeAddress(own))
    if (ownParsed?.family === parsed.family && ownParsed.value === parsed.value) return false
  }
  if (!isPrivateAddress(normalized)) return true
  return policy.privateCidrs.some((cidr) => inRange(parsed, cidr))
}
