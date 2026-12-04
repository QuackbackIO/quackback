/**
 * Reading an inbound alert: paths, the Down and Up value lists, presets, the
 * signature, the stored excerpt and the per-token rate budget.
 */
import { describe, expect, it } from 'vitest'
import { INBOUND_ALERT_PRESETS, matchingInboundPreset } from '@/lib/shared/status-inbound-alert'
import {
  INBOUND_EXCERPT_BYTES,
  InboundRateBudget,
  MAX_INBOUND_MESSAGE_CHARS,
  UnknownTokenLimiter,
  inboundAlertExcerpt,
  mapInboundAlert,
  readPath,
  signInboundAlert,
  verifyInboundSignature,
} from '../inbound-alert'

const body = {
  status: 'down',
  data: { 'a/b': 1, 'c~d': 2, checks: [{ state: 'alerting' }, { state: 'ok' }] },
  monitor: { up: false },
}

describe('readPath', () => {
  it('reads dotted paths and JSON Pointers, array indexes included', () => {
    expect(readPath(body, 'status')).toBe('down')
    expect(readPath(body, 'data.checks.1.state')).toBe('ok')
    expect(readPath(body, '/data/checks/0/state')).toBe('alerting')
    expect(readPath(body, '/data/a~1b')).toBe(1)
    expect(readPath(body, '/data/c~0d')).toBe(2)
    expect(readPath(body, 'monitor.up')).toBe(false)
  })

  it('finds nothing off the path, in inherited properties, or past the depth cap', () => {
    expect(readPath(body, 'missing')).toBeUndefined()
    expect(readPath(body, 'status.length')).toBeUndefined()
    expect(readPath(body, 'data.checks.9.state')).toBeUndefined()
    expect(readPath(body, 'data.checks.01')).toBeUndefined()
    expect(readPath({}, 'constructor')).toBeUndefined()
    expect(readPath({}, '__proto__')).toBeUndefined()
    expect(readPath(body, 'a..b')).toBeUndefined()
    expect(readPath(body, Array.from({ length: 17 }, () => 'a').join('.'))).toBeUndefined()
  })
})

describe('mapInboundAlert', () => {
  const mapping = {
    statePath: 'status',
    downValues: ['down', 'Critical'],
    upValues: ['up'],
    messagePath: 'message',
    alertIdPath: 'id',
  }

  it('maps the Down and Up values, ignoring case, with the message and alert id', () => {
    expect(mapInboundAlert({ status: 'CRITICAL', message: 'Disk full', id: 42 }, mapping)).toEqual({
      verdict: 'down',
      state: 'CRITICAL',
      message: 'Disk full',
      alertId: '42',
    })
    expect(mapInboundAlert({ status: ' up ' }, mapping)).toEqual({
      verdict: 'up',
      state: 'up',
      message: null,
      alertId: null,
    })
  })

  it('ignores a state in neither list, a missing state and a non-scalar one', () => {
    expect(mapInboundAlert({ status: 'paused' }, mapping)).toBeNull()
    expect(mapInboundAlert({}, mapping)).toBeNull()
    expect(mapInboundAlert({ status: { value: 'down' } }, mapping)).toBeNull()
    expect(mapInboundAlert('down', mapping)).toBeNull()
  })

  it('keeps the message to one line of plain text', () => {
    expect(
      mapInboundAlert({ status: 'down', message: 'Disk\n\tfull\u0007 now' }, mapping)?.message
    ).toBe('Disk full now')
  })

  it('caps the message', () => {
    const long = 'x'.repeat(1000)
    expect(mapInboundAlert({ status: 'down', message: long }, mapping)?.message).toHaveLength(
      MAX_INBOUND_MESSAGE_CHARS
    )
  })

  it('reads booleans and numbers as their text', () => {
    const boolean = { ...INBOUND_ALERT_PRESETS.is_up, alertIdPath: null }
    expect(mapInboundAlert({ is_up: false }, boolean)?.verdict).toBe('down')
    expect(mapInboundAlert({ is_up: true }, boolean)?.verdict).toBe('up')
    expect(mapInboundAlert({ is_up: 'TRUE' }, boolean)?.verdict).toBe('up')
    expect(
      mapInboundAlert({ code: 0 }, { statePath: 'code', downValues: ['0'], upValues: ['1'] })
    ).toMatchObject({ verdict: 'down', state: '0' })
  })

  it('reads each preset shape', () => {
    expect(
      mapInboundAlert({ status: 'down', message: 'm' }, INBOUND_ALERT_PRESETS.status_up_down)
    ).toMatchObject({ verdict: 'down', message: 'm' })
    expect(
      mapInboundAlert({ state: 'alerting' }, INBOUND_ALERT_PRESETS.state_alerting_ok)?.verdict
    ).toBe('down')
    expect(mapInboundAlert({ state: 'ok' }, INBOUND_ALERT_PRESETS.state_alerting_ok)?.verdict).toBe(
      'up'
    )
  })

  it('names the preset a mapping matches, and none once edited', () => {
    expect(matchingInboundPreset(INBOUND_ALERT_PRESETS.state_alerting_ok)).toBe('state_alerting_ok')
    expect(
      matchingInboundPreset({ ...INBOUND_ALERT_PRESETS.status_up_down, downValues: ['DOWN'] })
    ).toBe('status_up_down')
    expect(
      matchingInboundPreset({ ...INBOUND_ALERT_PRESETS.status_up_down, statePath: 'data.status' })
    ).toBeNull()
  })
})

describe('verifyInboundSignature', () => {
  const raw = new TextEncoder().encode('{"status":"down"}')
  const secret = 'a shared secret of some length'
  const signature = signInboundAlert(raw, secret)

  it('accepts the HMAC-SHA256 of the raw body as hex, with or without sha256=', () => {
    expect(signature).toMatch(/^[0-9a-f]{64}$/)
    expect(verifyInboundSignature(raw, secret, signature)).toBe(true)
    expect(verifyInboundSignature(raw, secret, `sha256=${signature.toUpperCase()}`)).toBe(true)
  })

  it('refuses a missing, malformed, wrong-secret or other-body signature', () => {
    expect(verifyInboundSignature(raw, secret, null)).toBe(false)
    expect(verifyInboundSignature(raw, secret, 'abc')).toBe(false)
    expect(verifyInboundSignature(raw, 'another secret', signature)).toBe(false)
    const other = new TextEncoder().encode('{"status":"up"}')
    expect(verifyInboundSignature(other, secret, signature)).toBe(false)
  })
})

describe('inboundAlertExcerpt', () => {
  it('redacts values under secret-looking keys at any depth', () => {
    const excerpt = inboundAlertExcerpt({
      status: 'down',
      apiKey: 'k',
      nested: [{ password: 'p', Authorization: 'Bearer x', note: 'kept' }],
    })
    expect(excerpt).not.toContain('Bearer x')
    expect(excerpt).not.toContain('"p"')
    expect(JSON.parse(excerpt)).toEqual({
      status: 'down',
      apiKey: '[redacted]',
      nested: [{ password: '[redacted]', Authorization: '[redacted]', note: 'kept' }],
    })
  })

  it('is at most 1 KiB, cut on a character boundary', () => {
    const excerpt = inboundAlertExcerpt({ message: 'é'.repeat(2000) })
    expect(Buffer.byteLength(excerpt, 'utf8')).toBeLessThanOrEqual(INBOUND_EXCERPT_BYTES)
    expect(excerpt).not.toContain('�')
  })
})

describe('InboundRateBudget', () => {
  it('allows a burst up to the capacity, then refuses until it refills', () => {
    const budget = new InboundRateBudget(3, 1_000)
    expect([0, 0, 0, 0].map((t) => budget.take('a', t))).toEqual([true, true, true, false])
    expect(budget.take('b', 0)).toBe(true)
    expect(budget.take('a', 999)).toBe(false)
    // Two seconds after the burst, two deliveries have refilled.
    expect(budget.take('a', 2_000)).toBe(true)
    expect(budget.take('a', 2_000)).toBe(true)
    expect(budget.take('a', 2_000)).toBe(false)
  })

  it('forgets the oldest tokens past its size', () => {
    const budget = new InboundRateBudget(1, 60_000, 2)
    budget.take('a', 0)
    budget.take('b', 0)
    budget.take('c', 0)
    expect(budget.take('a', 0)).toBe(true)
    expect(budget.take('c', 0)).toBe(false)
  })
})

describe('UnknownTokenLimiter', () => {
  it('lets a client guess a few tokens, then refuses its lookups until it refills', () => {
    const limiter = new UnknownTokenLimiter({ perClient: 2, perWorkspace: 100, refillMs: 1_000 })
    const take = (client: string, t: number) => limiter.reserve({ client, workspace: 'w' }, t)
    expect([take('1.2.3.4', 0), take('1.2.3.4', 0), take('1.2.3.4', 0)]).toEqual([
      true,
      true,
      false,
    ])
    // Another client still may.
    expect(take('5.6.7.8', 0)).toBe(true)
    expect(take('1.2.3.4', 1_000)).toBe(true)
  })

  it('bounds the misses of every client together, per workspace, for clients that missed', () => {
    const limiter = new UnknownTokenLimiter({ perClient: 100, perWorkspace: 3, refillMs: 1_000 })
    const guess = (client: string, workspace = 'w') => {
      const from = { client, workspace }
      if (!limiter.reserve(from, 0)) return false
      limiter.miss(from, 0)
      return true
    }
    for (let i = 0; i < 3; i++) expect(guess(`10.0.0.${i}`)).toBe(true)
    // The workspace's misses are spent: a client that missed is refused.
    expect(guess('10.0.0.0')).toBe(false)
    // A new address is looked up once, then its own miss shuts it out.
    expect(guess('10.0.0.9')).toBe(true)
    expect(guess('10.0.0.9')).toBe(false)
    expect(guess('10.0.0.9', 'other')).toBe(true)
  })

  it('never spends the workspace on lookups that found a monitor', () => {
    const limiter = new UnknownTokenLimiter({ perClient: 2, perWorkspace: 1, refillMs: 60_000 })
    for (let i = 0; i < 20; i++) {
      const from = { client: `10.0.1.${i}`, workspace: 'w' }
      expect(limiter.reserve(from, 0)).toBe(true)
      limiter.refund(from, 0)
    }
    const spender = { client: '9.9.9.9', workspace: 'w' }
    expect(limiter.reserve(spender, 0)).toBe(true)
    limiter.miss(spender, 0)
    expect(limiter.reserve(spender, 0)).toBe(false)
    // A sender with no misses of its own is still looked up.
    expect(limiter.reserve({ client: '10.0.1.0', workspace: 'w' }, 0)).toBe(true)
  })

  it('gives a place back when the token named a monitor after all', () => {
    const limiter = new UnknownTokenLimiter({ perClient: 1, perWorkspace: 1, refillMs: 60_000 })
    const from = { client: '1.2.3.4', workspace: 'w' }
    expect(limiter.reserve(from, 0)).toBe(true)
    limiter.refund(from, 0)
    expect(limiter.reserve(from, 0)).toBe(true)
    expect(limiter.reserve(from, 0)).toBe(false)
  })
})
