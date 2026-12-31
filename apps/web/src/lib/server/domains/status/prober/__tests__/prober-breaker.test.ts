/**
 * The circuit breaker's pure parts: the hosts leg on a fake clock, canary
 * configuration and the canary majority.
 */
import { describe, expect, it } from 'vitest'
import {
  BREAKER_MIN_HOSTS,
  BREAKER_WINDOW_MS,
  DEFAULT_CANARY_INTERVAL_MS,
  HostFailureTracker,
  MIN_CANARY_INTERVAL_MS,
  canaryConfig,
  canaryMajorityFailed,
  hostsLegTripped,
} from '../prober-breaker'
import { monitorProbeHost } from '../../monitor/probe-monitor'

const T0 = 1_800_000_000_000
const host = (i: number) => `h${i}.example.com`

/** `total` hosts that passed long ago, then `failing` of them fail at `at`. */
function fleet(total: number, failing: number, at: number) {
  const tracker = new HostFailureTracker()
  for (let i = 0; i < total; i++) tracker.record(host(i), false, at - 10_000)
  for (let i = 0; i < failing; i++) tracker.record(host(i), true, at)
  return tracker
}

const tripped = (tracker: HostFailureTracker, now: number) =>
  hostsLegTripped(tracker.count(now - BREAKER_WINDOW_MS))

describe('hosts leg', () => {
  it('trips when more than 30% of the hosts checked in the window, and at least 20, newly fail', () => {
    expect(tripped(fleet(60, 20, T0), T0)).toBe(true) // 33%
    expect(tripped(fleet(66, 20, T0), T0)).toBe(true) // 30.3%
    expect(tripped(fleet(67, 20, T0), T0)).toBe(false) // 29.9%
    expect(tripped(fleet(70, 20, T0), T0)).toBe(false) // 28.6%
  })

  it('never trips below 20 failing hosts, whatever the ratio', () => {
    expect(BREAKER_MIN_HOSTS).toBe(20)
    expect(tripped(fleet(19, 19, T0), T0)).toBe(false)
    expect(tripped(fleet(20, 20, T0), T0)).toBe(true)
  })

  it('counts only hosts checked within the window', () => {
    const tracker = fleet(40, 20, T0)
    // 100 more hosts last checked before the window do not dilute the ratio.
    for (let i = 100; i < 200; i++) tracker.record(host(i), false, T0 - BREAKER_WINDOW_MS - 1)
    expect(tripped(tracker, T0)).toBe(true)
  })

  it('a host that started failing before the window is not newly failing', () => {
    const tracker = new HostFailureTracker()
    for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0 - 120_000)
    for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0)
    expect(tracker.count(T0 - BREAKER_WINDOW_MS)).toEqual({ checked: 25, failing: 0 })
    expect(tripped(tracker, T0)).toBe(false)
  })

  it('a host with no earlier check that fails is newly failing (a restart during an outage)', () => {
    const tracker = new HostFailureTracker()
    for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0 + i * 1_000)
    expect(tripped(tracker, T0 + 30_000)).toBe(true)
  })

  it('failures spread across the window trip it; the same failures over a longer span do not', () => {
    const spread = (gapMs: number) => {
      const tracker = new HostFailureTracker()
      for (let i = 0; i < 50; i++) tracker.record(host(i), false, T0 - 300_000)
      for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0 + i * gapMs)
      for (let i = 25; i < 50; i++) tracker.record(host(i), false, T0 + 24 * gapMs)
      return tripped(tracker, T0 + 24 * gapMs)
    }
    expect(spread(2_000)).toBe(true) // 25 failures inside 48 s
    expect(spread(5_000)).toBe(false) // only 13 inside the last 60 s
  })

  it('a pass ends the failing run; the held set is measured from the trip', () => {
    const tracker = fleet(50, 25, T0)
    const since = T0 - BREAKER_WINDOW_MS
    // Five minutes later, still failing: measured from the trip, it still holds.
    for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0 + 300_000)
    for (let i = 25; i < 50; i++) tracker.record(host(i), false, T0 + 300_000)
    expect(hostsLegTripped(tracker.count(since))).toBe(true)
    // Measured from now instead, nothing is newly failing.
    expect(tripped(tracker, T0 + 300_000)).toBe(false)
    // Our network is back: they pass, and the held set empties.
    for (let i = 0; i < 25; i++) tracker.record(host(i), false, T0 + 310_000)
    expect(tracker.count(since).failing).toBe(0)
  })

  it('forgets hosts no monitor checks', () => {
    const tracker = fleet(30, 25, T0)
    tracker.retain(new Set([host(0), host(1)]))
    expect(tracker.count(T0 - BREAKER_WINDOW_MS)).toEqual({ checked: 2, failing: 2 })
  })

  it("reads the host from each check type's target", () => {
    const http = (url: string) => monitorProbeHost({ type: 'http', request: { url } })
    expect(http('https://API.Example.com:8443/health?x=1')).toBe('api.example.com')
    expect(http('not a url')).toBeNull()
    expect(
      monitorProbeHost({ type: 'port', request: { host: 'DB.example.com', port: 5432 } })
    ).toBe('db.example.com')
    expect(
      monitorProbeHost({ type: 'dns', request: { host: 'Example.com.', recordType: 'A' } })
    ).toBe('example.com')
    expect(
      monitorProbeHost({
        type: 'dns',
        request: { host: 'example.com', recordType: 'A', resolver: '203.0.113.53' },
      })
    ).toBe('203.0.113.53')
  })
})

describe('canaries', () => {
  const urls = 'https://a.example.com/, https://b.example.org/ https://c.example.net/'

  it('are off by default and with off', () => {
    expect(canaryConfig({})).toBeNull()
    expect(canaryConfig({ QUACKBACK_MONITOR_CANARY_URLS: ' ' })).toBeNull()
    expect(canaryConfig({ QUACKBACK_MONITOR_CANARY_URLS: 'off' })).toBeNull()
  })

  it('need at least 3 usable URLs', () => {
    expect(
      canaryConfig({ QUACKBACK_MONITOR_CANARY_URLS: 'https://a.example.com/,ftp://b.example.org/' })
    ).toBeNull()
    expect(
      canaryConfig({
        QUACKBACK_MONITOR_CANARY_URLS: 'https://a.example.com/ https://a.example.com/ nope',
      })
    ).toBeNull()
    expect(canaryConfig({ QUACKBACK_MONITOR_CANARY_URLS: urls })).toEqual({
      urls: ['https://a.example.com/', 'https://b.example.org/', 'https://c.example.net/'],
      intervalMs: DEFAULT_CANARY_INTERVAL_MS,
    })
  })

  it('run every QUACKBACK_MONITOR_CANARY_INTERVAL seconds, at least every 10', () => {
    const at = (value: string) =>
      canaryConfig({
        QUACKBACK_MONITOR_CANARY_URLS: urls,
        QUACKBACK_MONITOR_CANARY_INTERVAL: value,
      })?.intervalMs
    expect(at('45')).toBe(45_000)
    expect(at('2')).toBe(MIN_CANARY_INTERVAL_MS)
    expect(at('soon')).toBe(DEFAULT_CANARY_INTERVAL_MS)
  })

  it('open the breaker on a majority of the configured canaries failing', () => {
    expect(canaryMajorityFailed([true, true, false], 3)).toBe(true)
    expect(canaryMajorityFailed([true, false, false], 3)).toBe(false)
    expect(canaryMajorityFailed([true, true, false, false], 4)).toBe(false)
    expect(canaryMajorityFailed([true, true, true, false], 4)).toBe(true)
    // A canary that could not be checked is not a failure.
    expect(canaryMajorityFailed([true, null, null], 3)).toBe(false)
  })
})
