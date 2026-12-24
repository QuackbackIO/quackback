import { createHmac } from 'crypto'
import { describe, expect, it } from 'vitest'
import {
  MAX_WIDGET_TOKEN_LIFETIME_SECONDS,
  createWidgetIdentityToken,
  verifyHS256JWT,
  verifyWidgetIdentityToken,
} from '../identity-token'

const SECRET = 'wgt_test_secret'
const NOW = 1_800_000_000

/** A token as a host app signs it, with exactly the claims given. */
function sign(claims: unknown, secret = SECRET): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${signature}`
}

const base = { sub: 'user_1', email: 'you@example.com' }
const verify = (claims: unknown) => verifyWidgetIdentityToken(sign(claims), SECRET, NOW)

describe('verifyWidgetIdentityToken expiry', () => {
  it('accepts an exp a few minutes ahead', () => {
    expect(verify({ ...base, exp: NOW + 300 })).toEqual({
      payload: { ...base, exp: NOW + 300 },
      expiry: 'ok',
    })
  })

  it('reads a numeric string exp as a number', () => {
    expect(verify({ ...base, exp: String(NOW + 300) })?.expiry).toBe('ok')
  })

  it('rejects an exp in the past', () => {
    expect(verify({ ...base, exp: NOW - 1 })).toBeNull()
  })

  it('rejects a numeric string exp in the past', () => {
    expect(verify({ ...base, exp: String(NOW - 1) })).toBeNull()
  })

  it('accepts a token at the second it expires', () => {
    expect(verify({ ...base, exp: NOW })?.expiry).toBe('ok')
  })

  it('reports a token with no exp as missing an expiry', () => {
    expect(verify(base)).toEqual({ payload: base, expiry: 'missing' })
  })

  it.each([
    ['null', null],
    ['zero', 0],
    ['a negative number', -5],
    ['a word', 'tomorrow'],
    ['an empty string', ''],
    ['a date string', '2030-01-01T00:00:00Z'],
    ['a boolean', true],
    ['an object', { at: NOW + 300 }],
  ])('reports an exp that is %s as missing an expiry', (_label, exp) => {
    expect(verify({ ...base, exp })?.expiry).toBe('missing')
  })

  it('accepts an exp exactly a day ahead', () => {
    expect(verify({ ...base, exp: NOW + MAX_WIDGET_TOKEN_LIFETIME_SECONDS })?.expiry).toBe('ok')
  })

  it('reports an exp more than a day ahead as too long', () => {
    expect(verify({ ...base, exp: NOW + MAX_WIDGET_TOKEN_LIFETIME_SECONDS + 1 })?.expiry).toBe(
      'too_long'
    )
  })

  it('reports an exp written in milliseconds as too long', () => {
    expect(verify({ ...base, exp: (NOW + 300) * 1000 })?.expiry).toBe('too_long')
  })

  it('reports nothing about expiry for a token signed with another secret', () => {
    expect(verifyWidgetIdentityToken(sign(base, 'wgt_other'), SECRET, NOW)).toBeNull()
  })

  it.each([['a string'], [42], [null], [['sub', 'user_1']]])(
    'rejects signed JSON that is not an object: %j',
    (payload) => {
      expect(verify(payload)).toBeNull()
    }
  )

  it('uses the current time by default', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(verifyWidgetIdentityToken(sign({ ...base, exp: now + 300 }), SECRET)?.expiry).toBe('ok')
    expect(verifyWidgetIdentityToken(sign({ ...base, exp: now - 300 }), SECRET)).toBeNull()
  })
})

describe('createWidgetIdentityToken', () => {
  it('signs tokens whose expiry is sound', () => {
    const token = createWidgetIdentityToken({ id: 'user_1', email: 'you@example.com' }, SECRET)
    expect(verifyWidgetIdentityToken(token, SECRET)?.expiry).toBe('ok')
  })
})

describe('verifyHS256JWT', () => {
  it('returns the claims of a token that verifies, with or without an exp', () => {
    expect(verifyHS256JWT(sign(base), SECRET)).toEqual(base)
  })

  it('returns null for a token past its exp', () => {
    expect(verifyHS256JWT(sign({ ...base, exp: 1 }), SECRET)).toBeNull()
  })
})
