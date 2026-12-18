import { describe, it, expect } from 'vitest'
import {
  monitorPrivateCidrs,
  monitorEgressIps,
  monitorUserAgent,
  monitorConcurrency,
} from '../probe-config'

const texts = (cidrs: { text: string }[]) => cidrs.map((c) => c.text)

describe('monitorPrivateCidrs', () => {
  it('defaults to the RFC 1918 and unique local ranges on a single workspace install', () => {
    expect(texts(monitorPrivateCidrs({}))).toEqual([
      '10.0.0.0/8',
      '172.16.0.0/12',
      '192.168.0.0/16',
      'fc00::/7',
    ])
  })

  it('defaults to nothing in pooled mode', () => {
    expect(monitorPrivateCidrs({ QUACKBACK_TENANCY: 'pooled' })).toEqual([])
  })

  it('reads an empty value as "allow nothing", not as unset', () => {
    expect(monitorPrivateCidrs({ QUACKBACK_MONITOR_PRIVATE_CIDRS: '' })).toEqual([])
    expect(monitorPrivateCidrs({ QUACKBACK_MONITOR_PRIVATE_CIDRS: '  ' })).toEqual([])
    expect(monitorPrivateCidrs({ QUACKBACK_MONITOR_PRIVATE_CIDRS: 'none' })).toEqual([])
  })

  it('uses the operator list when set, in either mode', () => {
    expect(
      texts(
        monitorPrivateCidrs({
          QUACKBACK_MONITOR_PRIVATE_CIDRS: '10.20.0.0/16',
          QUACKBACK_TENANCY: 'pooled',
        })
      )
    ).toEqual(['10.20.0.0/16'])
  })
})

describe('monitorEgressIps', () => {
  it('is empty when unset', () => {
    expect(monitorEgressIps({})).toEqual([])
    expect(monitorEgressIps({ QUACKBACK_MONITOR_EGRESS_IPS: '' })).toEqual([])
  })

  it('lists valid addresses and ranges, deduplicated, dropping junk', () => {
    expect(
      monitorEgressIps({
        QUACKBACK_MONITOR_EGRESS_IPS:
          ' 203.0.113.7, 2001:db8::7 ,198.51.100.0/24, not-an-ip, 203.0.113.7, 300.1.1.1',
      })
    ).toEqual(['203.0.113.7', '2001:db8::7', '198.51.100.0/24'])
  })
})

describe('monitorUserAgent', () => {
  it('names the monitor and carries the abuse contact', () => {
    const ua = monitorUserAgent({
      QUACKBACK_MONITOR_ABUSE_CONTACT: 'mailto:abuse@example.com',
      BASE_URL: 'https://acme.example.com',
    })
    expect(ua).toBe('Mozilla/5.0 (compatible; QuackbackMonitor/1.0; +mailto:abuse@example.com)')
  })

  it('falls back to the base URL as the contact', () => {
    expect(monitorUserAgent({ BASE_URL: 'https://acme.example.com' })).toBe(
      'Mozilla/5.0 (compatible; QuackbackMonitor/1.0; +https://acme.example.com)'
    )
  })

  it('omits the contact when none is configured', () => {
    expect(monitorUserAgent({})).toBe('Mozilla/5.0 (compatible; QuackbackMonitor/1.0)')
  })

  it('strips control characters and parentheses from the contact', () => {
    const ua = monitorUserAgent({ QUACKBACK_MONITOR_ABUSE_CONTACT: 'a@example.com\r\nX-Evil: 1)' })
    expect(ua).toBe('Mozilla/5.0 (compatible; QuackbackMonitor/1.0; +a@example.comX-Evil: 1)')
  })
})

describe('monitorConcurrency', () => {
  it('defaults to 100 in flight, 2 per host and per address, and 2 lookups', () => {
    expect(monitorConcurrency({})).toEqual({
      perProcess: 100,
      perHost: 2,
      perAddress: 2,
      lookups: 2,
    })
  })

  it('reads positive integers and ignores anything else', () => {
    expect(
      monitorConcurrency({
        QUACKBACK_MONITOR_MAX_IN_FLIGHT: '40',
        QUACKBACK_MONITOR_MAX_PER_TARGET: '3',
        QUACKBACK_MONITOR_MAX_LOOKUPS: '4',
      })
    ).toEqual({ perProcess: 40, perHost: 3, perAddress: 3, lookups: 4 })
    expect(
      monitorConcurrency({
        QUACKBACK_MONITOR_MAX_IN_FLIGHT: '0',
        QUACKBACK_MONITOR_MAX_PER_TARGET: 'lots',
        QUACKBACK_MONITOR_MAX_LOOKUPS: '-1',
      })
    ).toEqual({ perProcess: 100, perHost: 2, perAddress: 2, lookups: 2 })
  })
})
