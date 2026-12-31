/**
 * The circuit breaker's hosts leg in pooled mode, where many workspaces share
 * one source: no single workspace can open it, hosts are counted by
 * registrable name, and only failures that say something about our own
 * network count.
 */
import { describe, expect, it } from 'vitest'
import type { ProbeResult } from '../../monitor/probe-client'
import type { ProbeCause } from '../../monitor/probe-request'
import {
  BREAKER_MAX_HOSTS_PER_WORKSPACE,
  BREAKER_WINDOW_MS,
  HostFailureTracker,
  breakerHostKey,
  breakerReading,
  hostsLegTripped,
} from '../prober-breaker'

const T0 = 1_800_000_000_000
const SINCE = T0 - BREAKER_WINDOW_MS
const host = (i: number) => `t${i}.acme${i}.example`

/** `count` hosts that passed earlier, then fail at T0; host i belongs to `workspaceOf(i)`. */
function failAll(
  tracker: HostFailureTracker,
  count: number,
  workspaceOf: (i: number) => string,
  dns = false
) {
  for (let i = 0; i < count; i++) {
    tracker.record(host(i), false, T0 - 10_000, { workspace: workspaceOf(i) })
  }
  for (let i = 0; i < count; i++) {
    tracker.record(host(i), true, T0, { workspace: workspaceOf(i), dns })
  }
}

describe('pooled hosts leg', () => {
  it('one workspace cannot open it, however many of its hosts fail', () => {
    const tracker = new HostFailureTracker({ pooled: true })
    failAll(tracker, 60, () => 'ws_a')
    expect(tracker.count(SINCE).failing).toBe(BREAKER_MAX_HOSTS_PER_WORKSPACE)
    expect(hostsLegTripped(tracker.count(SINCE))).toBe(false)
  })

  it('opens when the failing hosts span enough workspaces', () => {
    const tracker = new HostFailureTracker({ pooled: true })
    failAll(tracker, 40, (i) => `ws_${i % 8}`)
    expect(tracker.count(SINCE)).toEqual({ checked: 40, failing: 40 })
    expect(hostsLegTripped(tracker.count(SINCE))).toBe(true)
  })

  it('a host several workspaces check is credited to one of them', () => {
    const tracker = new HostFailureTracker({ pooled: true })
    // Three workspaces check the same 30 hosts: at most 15 can be credited.
    for (const ws of ['ws_a', 'ws_b', 'ws_c']) failAll(tracker, 30, () => ws)
    expect(tracker.count(SINCE)).toEqual({ checked: 30, failing: 15 })
  })

  it('outside pooled mode one workspace still opens it', () => {
    const tracker = new HostFailureTracker()
    failAll(tracker, 25, () => 'ws_a')
    expect(hostsLegTripped(tracker.count(SINCE))).toBe(true)
  })

  it('a lookup failure counts only for a host seen passing', () => {
    const tracker = new HostFailureTracker({ pooled: true })
    // Names that never resolved: never counted.
    for (let i = 0; i < 40; i++) {
      tracker.record(host(i), true, T0, { workspace: `ws_${i % 8}`, dns: true })
    }
    expect(tracker.count(SINCE).failing).toBe(0)
    // Names that resolved before: our resolver may be down, so they count.
    const seen = new HostFailureTracker({ pooled: true })
    failAll(seen, 40, (i) => `ws_${i % 8}`, true)
    expect(hostsLegTripped(seen.count(SINCE))).toBe(true)
  })

  it('outside pooled mode a lookup failure counts like any other', () => {
    const tracker = new HostFailureTracker()
    for (let i = 0; i < 25; i++) tracker.record(host(i), true, T0, { dns: true })
    expect(hostsLegTripped(tracker.count(SINCE))).toBe(true)
  })
})

describe('breakerHostKey', () => {
  it('counts the subdomains of one registrable name as one host', () => {
    expect(breakerHostKey('a1.attacker.example')).toBe('attacker.example')
    expect(breakerHostKey('x.y.z.attacker.example')).toBe('attacker.example')
    expect(breakerHostKey('10.0.0.1.nip.io')).toBe('nip.io')
    expect(breakerHostKey('api.acme.co.uk')).toBe('acme.co.uk')
    expect(breakerHostKey('www.acme.com.au')).toBe('acme.com.au')
    expect(breakerHostKey('acme.com')).toBe('acme.com')
  })

  it('keeps addresses and single labels as they are', () => {
    expect(breakerHostKey('203.0.113.10')).toBe('203.0.113.10')
    expect(breakerHostKey('2001:db8::1')).toBe('2001:db8::1')
    expect(breakerHostKey('localhost')).toBe('localhost')
  })
})

describe('breakerReading', () => {
  const result = (outcome: ProbeResult['outcome'], cause: ProbeCause | null) =>
    ({ outcome, cause }) as ProbeResult

  it('counts transport failures, and wrong answers, as failures', () => {
    // A wrong answer from every target at once (a proxy or portal in our own
    // egress answering 503) is our network too.
    for (const cause of [
      'timeout',
      'connection',
      'connection_refused',
      'tls',
      'tls_handshake',
      'status_code',
      'keyword_missing',
      'keyword_present',
      'dns_mismatch',
      'bad_redirect',
      'redirect_loop',
      'too_many_redirects',
    ] as const) {
      expect(breakerReading(result('down', cause)), cause).toBe('fail')
    }
  })

  it('counts lookup failures as lookup failures', () => {
    for (const cause of ['dns', 'dns_no_records', 'dns_server'] as const) {
      expect(breakerReading(result('down', cause)), cause).toBe('fail_dns')
    }
  })

  it('reads a passing check as a pass', () => {
    expect(breakerReading(result('up', null))).toBe('pass')
  })

  it('ignores what says nothing about the network', () => {
    for (const cause of [
      'blocked_address',
      'blocked_port',
      'invalid_url',
      'invalid_request',
    ] as const) {
      expect(breakerReading(result('down', cause)), cause).toBeNull()
    }
    expect(breakerReading(result('not_checked', 'busy'))).toBeNull()
  })
})
