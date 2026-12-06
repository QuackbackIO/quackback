import { describe, expect, it } from 'vitest'
import { readSegmentAdmission } from '../oidc-segment-admission'

describe('OIDC segment admission claims', () => {
  const profile = { generatedNames: [], emailVerified: true }

  it('does not use a stored token even if it would grant access', () => {
    expect(() =>
      readSegmentAdmission({ fresh: false, claims: { access: true } }, 'access')
    ).toThrow('requires fresh claims')
  })

  it('requires verification of the resolved provider address, not a raw claim by itself', () => {
    const read = readSegmentAdmission(
      {
        fresh: true,
        claims: { access: true, email_verified: true },
        profile: { ...profile, emailVerified: false },
      },
      'access'
    )
    expect(read.allowed).toBe(false)
  })

  it.each([undefined, null, false, 'true', 1])('denies a non-grant: %s', (access) => {
    expect(
      readSegmentAdmission({ fresh: true, claims: { access }, profile }, 'access').allowed
    ).toBe(false)
  })

  it('accepts a freshly verified boolean true', () => {
    expect(
      readSegmentAdmission({ fresh: true, claims: { access: true }, profile }, 'access').allowed
    ).toBe(true)
  })
})
