/**
 * Client-safe validation for trusted-sender entries, shared by the spam
 * filter service (server) and the admin settings UI (client). Pure unit test.
 */
import { describe, it, expect } from 'vitest'
import { normalizeTrustedSenderEntry } from '../trusted-senders'

describe('normalizeTrustedSenderEntry', () => {
  it('trims and lower-cases a full address', () => {
    expect(normalizeTrustedSenderEntry('  Jane@ACME.com ')).toBe('jane@acme.com')
  })

  it('accepts a bare or @-prefixed domain', () => {
    expect(normalizeTrustedSenderEntry('acme.com')).toBe('acme.com')
    expect(normalizeTrustedSenderEntry('@acme.com')).toBe('@acme.com')
  })

  it('rejects implausible entries instead of storing a never-match', () => {
    expect(normalizeTrustedSenderEntry('')).toBeNull()
    expect(normalizeTrustedSenderEntry('   ')).toBeNull()
    expect(normalizeTrustedSenderEntry('not an address')).toBeNull()
    expect(normalizeTrustedSenderEntry('nodot')).toBeNull()
    expect(normalizeTrustedSenderEntry('jane@')).toBeNull()
    expect(normalizeTrustedSenderEntry('@')).toBeNull()
  })

  it('rejects non-strings and over-long entries', () => {
    expect(normalizeTrustedSenderEntry(42)).toBeNull()
    expect(normalizeTrustedSenderEntry(null)).toBeNull()
    expect(normalizeTrustedSenderEntry(`${'a'.repeat(320)}.com`)).toBeNull()
  })

  it('accepts an entry of exactly the longest address length, and nothing longer', () => {
    const longest = `${'a'.repeat(316)}.com`
    expect(longest).toHaveLength(320)
    expect(normalizeTrustedSenderEntry(longest)).toBe(longest)
    expect(normalizeTrustedSenderEntry(`a${longest}`)).toBeNull()
  })

  it('keeps a single-character first label whole', () => {
    expect(normalizeTrustedSenderEntry('x.io')).toBe('x.io')
    expect(normalizeTrustedSenderEntry('@x.io')).toBe('@x.io')
  })

  it('rejects an entry with characters outside an address before or after it', () => {
    expect(normalizeTrustedSenderEntry('<jane@acme.com')).toBeNull()
    expect(normalizeTrustedSenderEntry('jane@acme.com>')).toBeNull()
    expect(normalizeTrustedSenderEntry('!acme.com')).toBeNull()
    expect(normalizeTrustedSenderEntry('acme.com!')).toBeNull()
  })
})
