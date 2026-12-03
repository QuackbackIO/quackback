import { describe, expect, it } from 'vitest'
import {
  e2eDnsResolverServer,
  e2eMonitorClock,
  isE2eMonitorHost,
  isE2eMonitorTarget,
} from '../monitors'

const ENV = {
  E2E_HARNESS: '1',
  BASE_URL: 'http://acme.localhost:3000',
  E2E_MONITOR_TARGETS: 'monitor-target.localhost:4016,monitor-target.localhost:4017',
}
const target = (url: string, env: Record<string, string | undefined> = ENV) =>
  isE2eMonitorTarget(new URL(url), env)

describe('isE2eMonitorTarget', () => {
  it('accepts the configured host, and names under it, on a configured port', () => {
    expect(target('http://monitor-target.localhost:4016/t/abc')).toBe(true)
    expect(target('https://MONITOR-TARGET.localhost:4017/')).toBe(true)
    expect(target('https://h7.monitor-target.localhost:4017/t/abc')).toBe(true)
  })

  it('is refused without the harness flag or on a public BASE_URL', () => {
    expect(
      target('http://monitor-target.localhost:4016/', { ...ENV, E2E_HARNESS: undefined })
    ).toBe(false)
    expect(
      target('http://monitor-target.localhost:4016/', {
        ...ENV,
        BASE_URL: 'https://status.example.com',
      })
    ).toBe(false)
    expect(
      target('http://monitor-target.localhost:4016/', { ...ENV, QUACKBACK_TENANCY: 'pooled' })
    ).toBe(false)
  })

  it('is refused when no target is configured', () => {
    expect(
      target('http://monitor-target.localhost:4016/', { ...ENV, E2E_MONITOR_TARGETS: undefined })
    ).toBe(false)
  })

  it('refuses other ports, other hosts and look-alikes', () => {
    expect(target('http://monitor-target.localhost:5432/')).toBe(false)
    expect(target('http://monitor-target.localhost/')).toBe(false)
    expect(target('http://other.localhost:4016/')).toBe(false)
    expect(target('http://localhost:4016/')).toBe(false)
    expect(target('http://evilmonitor-target.localhost:4016/')).toBe(false)
    expect(target('http://monitor-target.localhost.example.com:4016/')).toBe(false)
    expect(target('http://127.0.0.1:4016/')).toBe(false)
  })

  it('ignores a configured entry that is not a loopback name', () => {
    const env = { ...ENV, E2E_MONITOR_TARGETS: 'example.com:443,10.0.0.5:80,127.0.0.1:4016' }
    expect(target('https://example.com/', env)).toBe(false)
    expect(target('http://10.0.0.5/', env)).toBe(false)
    expect(target('http://127.0.0.1:4016/', env)).toBe(false)
  })
})

describe('isE2eMonitorHost', () => {
  it("matches a Port check's host and port the way a URL matches", () => {
    expect(isE2eMonitorHost('monitor-target.localhost', 4016, ENV)).toBe(true)
    expect(isE2eMonitorHost('h1.monitor-target.localhost.', 4017, ENV)).toBe(true)
    expect(isE2eMonitorHost('monitor-target.localhost', 5432, ENV)).toBe(false)
    expect(isE2eMonitorHost('127.0.0.1', 4016, ENV)).toBe(false)
    expect(
      isE2eMonitorHost('monitor-target.localhost', 4016, { ...ENV, E2E_HARNESS: undefined })
    ).toBe(false)
  })
})

describe('e2eDnsResolverServer', () => {
  const DNS_ENV = { ...ENV, E2E_MONITOR_DNS_PORT: '4020' }

  it('sends a DNS check whose server is 127.0.0.1 to the stub, behind the gate only', () => {
    expect(e2eDnsResolverServer('127.0.0.1', DNS_ENV)).toBe('127.0.0.1:4020')
    expect(e2eDnsResolverServer('127.0.0.1', { ...DNS_ENV, E2E_HARNESS: undefined })).toBeNull()
    expect(
      e2eDnsResolverServer('127.0.0.1', { ...DNS_ENV, BASE_URL: 'https://status.example.com' })
    ).toBeNull()
    expect(e2eDnsResolverServer('127.0.0.1', ENV)).toBeNull()
  })

  it('never redirects any other server, nor a bad port', () => {
    expect(e2eDnsResolverServer('203.0.113.53', DNS_ENV)).toBeNull()
    expect(e2eDnsResolverServer('::1', DNS_ENV)).toBeNull()
    expect(e2eDnsResolverServer('127.0.0.2', DNS_ENV)).toBeNull()
    expect(e2eDnsResolverServer('127.0.0.1', { ...DNS_ENV, E2E_MONITOR_DNS_PORT: '0' })).toBeNull()
    expect(e2eDnsResolverServer('127.0.0.1', { ...DNS_ENV, E2E_MONITOR_DNS_PORT: 'x' })).toBeNull()
  })
})

describe('e2eMonitorClock', () => {
  const CLOCK_ENV = {
    ...ENV,
    E2E_MONITOR_INTERVAL_FLOOR_SECONDS: '2',
    E2E_PROBER_RELOAD_MS: '1000',
    E2E_MONITOR_FLUSH_SECONDS: '5',
  }

  it('reads each clock behind the gate', () => {
    expect(e2eMonitorClock('intervalFloorSeconds', CLOCK_ENV)).toBe(2)
    expect(e2eMonitorClock('proberReloadMs', CLOCK_ENV)).toBe(1000)
    expect(e2eMonitorClock('flushSeconds', CLOCK_ENV)).toBe(5)
  })

  it('is null with the gate closed, so production keeps its floors', () => {
    expect(
      e2eMonitorClock('intervalFloorSeconds', { ...CLOCK_ENV, E2E_HARNESS: undefined })
    ).toBeNull()
    expect(
      e2eMonitorClock('flushSeconds', { ...CLOCK_ENV, BASE_URL: 'https://status.example.com' })
    ).toBeNull()
  })

  it('is null when unset, zero or not a whole number', () => {
    expect(e2eMonitorClock('intervalFloorSeconds', ENV)).toBeNull()
    for (const value of ['0', '-1', '1.5', 'abc', '']) {
      expect(
        e2eMonitorClock('intervalFloorSeconds', {
          ...ENV,
          E2E_MONITOR_INTERVAL_FLOOR_SECONDS: value,
        })
      ).toBeNull()
    }
  })
})
