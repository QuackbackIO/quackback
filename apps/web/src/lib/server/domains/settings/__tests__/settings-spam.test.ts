/**
 * Trusted-sender matching for the inbound spam filter: exact addresses and
 * bare/`@`-prefixed domains, case-insensitive, with null/empty inputs never
 * matching. Pure unit test.
 */
import { describe, it, expect } from 'vitest'
import { MAX_TRUSTED_SENDERS, isTrustedSender, parseSpamFilterConfig } from '../settings.spam'

describe('isTrustedSender', () => {
  it('matches an exact address, case-insensitively', () => {
    expect(isTrustedSender('jane@acme.com', ['jane@acme.com'])).toBe(true)
    expect(isTrustedSender('Jane@Acme.COM', ['jane@acme.com'])).toBe(true)
    expect(isTrustedSender('jane@acme.com', ['JANE@ACME.COM'])).toBe(true)
  })

  it('matches a bare or @-prefixed domain against the sender domain', () => {
    expect(isTrustedSender('anyone@acme.com', ['acme.com'])).toBe(true)
    expect(isTrustedSender('anyone@acme.com', ['@acme.com'])).toBe(true)
    expect(isTrustedSender('anyone@ACME.com', ['acme.com'])).toBe(true)
  })

  it('does not match a different address or a mere suffix domain', () => {
    expect(isTrustedSender('jane@other.com', ['jane@acme.com'])).toBe(false)
    // Suffix safety: "acme.com" must not trust "evilacme.com".
    expect(isTrustedSender('jane@evilacme.com', ['acme.com'])).toBe(false)
    // Subdomains are not implied by a parent-domain entry.
    expect(isTrustedSender('jane@sub.acme.com', ['acme.com'])).toBe(false)
  })

  it('never matches a null/empty sender or an empty list', () => {
    expect(isTrustedSender(null, ['acme.com'])).toBe(false)
    expect(isTrustedSender('', ['acme.com'])).toBe(false)
    expect(isTrustedSender('jane@acme.com', [])).toBe(false)
  })

  it('matches when any one entry of a longer list matches', () => {
    const list = ['partner.example', 'jane@acme.com', 'other.example']
    expect(isTrustedSender('jane@acme.com', list)).toBe(true)
    expect(isTrustedSender('anyone@other.example', list)).toBe(true)
    expect(isTrustedSender('john@acme.com', list)).toBe(false)
  })

  it('ignores whitespace around a stored entry', () => {
    expect(isTrustedSender('jane@acme.com', [' acme.com '])).toBe(true)
  })

  it('never matches a sender that is not a whole address', () => {
    // No local part, no domain, and no @ at all: none of them names a sender,
    // so a domain entry must not be read out of one.
    expect(isTrustedSender('@acme.com', ['acme.com'])).toBe(false)
    expect(isTrustedSender('jane@', ['@'])).toBe(false)
    expect(isTrustedSender('acme.com', ['acme.com'])).toBe(false)
  })
})

describe('parseSpamFilterConfig', () => {
  it('defaults to an empty trusted-sender list with the AI classifier on', () => {
    const defaults = { trustedSenders: [], aiClassifier: true }
    expect(parseSpamFilterConfig(null)).toEqual(defaults)
    expect(parseSpamFilterConfig('not json')).toEqual(defaults)
    expect(parseSpamFilterConfig('{}')).toEqual(defaults)
    expect(parseSpamFilterConfig('null')).toEqual(defaults)
  })

  it('keeps only plausible string entries, normalized', () => {
    expect(
      parseSpamFilterConfig(
        JSON.stringify({ trustedSenders: [' Jane@ACME.com ', '', 42, 'acme.com', null] })
      )
    ).toEqual({ trustedSenders: ['jane@acme.com', 'acme.com'], aiClassifier: true })
  })

  it('caps the list at the most entries a workspace may trust', () => {
    const entries = Array.from({ length: MAX_TRUSTED_SENDERS + 1 }, (_, i) => `d${i}.example`)
    const parsed = parseSpamFilterConfig(JSON.stringify({ trustedSenders: entries }))
    expect(parsed.trustedSenders).toEqual(entries.slice(0, MAX_TRUSTED_SENDERS))
  })

  it('honours a stored aiClassifier switch independently of the list', () => {
    expect(parseSpamFilterConfig('{"aiClassifier":false}')).toEqual({
      trustedSenders: [],
      aiClassifier: false,
    })
    expect(
      parseSpamFilterConfig('{"trustedSenders":"broken","aiClassifier":false}').aiClassifier
    ).toBe(false)
    expect(parseSpamFilterConfig('{"aiClassifier":"no"}').aiClassifier).toBe(true)
  })
})
