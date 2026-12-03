import { describe, it, expect } from 'vitest'
import { parseCidrList, isProbeAddressAllowed, normalizeAddress } from '../probe-address'

const NO_OWN = new Set<string>()

describe('parseCidrList', () => {
  it('parses IPv4 and IPv6 ranges', () => {
    const cidrs = parseCidrList('10.0.0.0/8, 192.168.0.0/16,fc00::/7')
    expect(cidrs.map((c) => c.text)).toEqual(['10.0.0.0/8', '192.168.0.0/16', 'fc00::/7'])
  })

  it('reads a bare address as a single-address range', () => {
    expect(parseCidrList('10.1.2.3').map((c) => c.text)).toEqual(['10.1.2.3/32'])
    expect(parseCidrList('fd12::1').map((c) => c.text)).toEqual(['fd12::1/128'])
  })

  it('drops malformed entries instead of widening the range', () => {
    const cidrs = parseCidrList('10.0.0.0/33, banana, 10.0.0.0/-1, 1.2.3/8, ::1/129, 172.16.0.0/12')
    expect(cidrs.map((c) => c.text)).toEqual(['172.16.0.0/12'])
  })

  it('returns nothing for an empty string', () => {
    expect(parseCidrList('')).toEqual([])
    expect(parseCidrList(' , ')).toEqual([])
  })
})

describe('normalizeAddress', () => {
  it('unwraps IPv4-mapped IPv6 and strips brackets and zones', () => {
    expect(normalizeAddress('::ffff:10.0.0.1')).toBe('10.0.0.1')
    expect(normalizeAddress('[::ffff:7f00:1]')).toBe('127.0.0.1')
    expect(normalizeAddress('fe80::1%eth0')).toBe('fe80::1')
  })
})

describe('isProbeAddressAllowed', () => {
  const none = { privateCidrs: parseCidrList(''), ownAddresses: NO_OWN }
  const rfc1918 = {
    privateCidrs: parseCidrList('10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7'),
    ownAddresses: NO_OWN,
  }
  const everything = { privateCidrs: parseCidrList('0.0.0.0/0,::/0'), ownAddresses: NO_OWN }

  it('allows public addresses', () => {
    expect(isProbeAddressAllowed('203.0.113.10', none)).toBe(true)
    expect(isProbeAddressAllowed('2606:4700::1', none)).toBe(true)
  })

  it('refuses private ranges when the allowlist is empty', () => {
    for (const addr of ['10.0.0.5', '172.16.1.1', '192.168.1.1', 'fd12::1', '::ffff:10.0.0.5']) {
      expect(isProbeAddressAllowed(addr, none), addr).toBe(false)
    }
  })

  it('allows private ranges named in the allowlist', () => {
    for (const addr of ['10.0.0.5', '172.16.1.1', '192.168.1.1', 'fd12::1', '::ffff:10.0.0.5']) {
      expect(isProbeAddressAllowed(addr, rfc1918), addr).toBe(true)
    }
  })

  it('keeps private ranges outside the allowlist refused', () => {
    expect(isProbeAddressAllowed('100.64.0.1', rfc1918)).toBe(false)
    expect(isProbeAddressAllowed('198.18.0.1', rfc1918)).toBe(false)
  })

  it('always refuses loopback, link-local, unspecified and instance metadata addresses', () => {
    const never = [
      '127.0.0.1',
      '127.8.9.10',
      '::1',
      '0.0.0.0',
      '::',
      '169.254.169.254',
      '169.254.0.1',
      'fe80::1',
      '168.63.129.16',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '224.0.0.1',
      'ff02::1',
      '255.255.255.255',
    ]
    for (const policy of [none, rfc1918, everything]) {
      for (const addr of never) {
        expect(isProbeAddressAllowed(addr, policy), addr).toBe(false)
      }
    }
  })

  it('always refuses tunnelled IPv6 forms that embed an IPv4 address', () => {
    for (const addr of ['64:ff9b::7f00:1', '2002:7f00:1::1', '2001:0::1']) {
      expect(isProbeAddressAllowed(addr, rfc1918), addr).toBe(false)
    }
  })

  it('always refuses IPv4-translated (SIIT) addresses, which embed an IPv4 address', () => {
    for (const addr of ['::ffff:0:7f00:1', '::ffff:0:a9fe:a9fe', '::ffff:0:808:808']) {
      expect(isProbeAddressAllowed(addr, rfc1918), addr).toBe(false)
    }
  })

  it("always refuses the instance's own addresses", () => {
    const own = { ...rfc1918, ownAddresses: new Set(['10.9.8.7', 'fd00:1::7']) }
    expect(isProbeAddressAllowed('10.9.8.7', own)).toBe(false)
    expect(isProbeAddressAllowed('::ffff:10.9.8.7', own)).toBe(false)
    expect(isProbeAddressAllowed('fd00:1::7', own)).toBe(false)
    expect(isProbeAddressAllowed('10.9.8.6', own)).toBe(true)
  })

  it('refuses anything that is not an IP address', () => {
    for (const addr of ['', 'localhost', '1.2.3', '999.1.1.1', 'example.com', '::g']) {
      expect(isProbeAddressAllowed(addr, everything), addr).toBe(false)
    }
  })
})
