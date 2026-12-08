/**
 * Domain changes write audit rows: a domain added, proven or removed, and a
 * section's web address set, cleared or confirmed. A check that proves
 * nothing, and a refusal handed back as a value, write nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  record: vi.fn(),
  addDomain: vi.fn(),
  getDomain: vi.fn(),
  checkDomainOwnership: vi.fn(),
  removeDomain: vi.fn(),
  setSectionDomain: vi.fn(),
  verifySectionDomain: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: mocks.requireAuth,
  assertAnyPermission: vi.fn(),
}))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/domains/domain-proof/domains.service', () => ({
  addDomain: mocks.addDomain,
  getDomain: mocks.getDomain,
  checkDomainOwnership: mocks.checkDomainOwnership,
  removeDomain: mocks.removeDomain,
}))
vi.mock('@/lib/server/domains/settings/section-domains.service', () => ({
  setSectionDomain: mocks.setSectionDomain,
  verifySectionDomain: mocks.verifySectionDomain,
  getSectionDomainsView: vi.fn(),
}))

import { addDomainFn, checkDomainOwnershipFn, removeDomainFn } from '../domains'
import { setSectionDomainFn, verifySectionDomainFn } from '../section-domains'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: [],
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.getDomain.mockResolvedValue(null)
})

describe('domain audit rows', () => {
  it('records an added domain under its stored name', async () => {
    mocks.addDomain.mockResolvedValue({ name: 'acme.example' })
    await addDomainFn({ data: { name: 'ACME.example' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'domain.added',
      target: { type: 'domain', id: 'acme.example' },
    })
  })

  it('records nothing for a name that was already added', async () => {
    mocks.getDomain.mockResolvedValue({ name: 'acme.example' })
    mocks.addDomain.mockResolvedValue({ name: 'acme.example' })
    await expect(addDomainFn({ data: { name: 'acme.example' } })).resolves.toEqual({
      name: 'acme.example',
    })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it("records a check that finds the domain's own record", async () => {
    mocks.checkDomainOwnership.mockResolvedValue({ ok: true, via: 'dns' })
    await checkDomainOwnershipFn({ data: { name: 'acme.example' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'domain.verified',
      target: { type: 'domain', id: 'acme.example' },
    })
  })

  it('records nothing for a check that rests on an already-proven zone', async () => {
    mocks.checkDomainOwnership.mockResolvedValue({ ok: true, via: 'sending' })
    await checkDomainOwnershipFn({ data: { name: 'acme.example' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing for a check that finds no record', async () => {
    mocks.checkDomainOwnership.mockResolvedValue({ ok: false, reason: 'missing' })
    await expect(checkDomainOwnershipFn({ data: { name: 'acme.example' } })).resolves.toEqual({
      ok: false,
      reason: 'missing',
    })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records a removed domain', async () => {
    await removeDomainFn({ data: { name: 'acme.example' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'domain.removed',
      target: { type: 'domain', id: 'acme.example' },
    })
  })

  it('records nothing for a removal that is refused', async () => {
    mocks.removeDomain.mockRejectedValue(new Error('in use'))
    await expect(removeDomainFn({ data: { name: 'acme.example' } })).rejects.toThrow('in use')
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('section domain audit rows', () => {
  const verified = { hostname: 'help.acme.example', verifiedAt: '2026-01-01T00:00:00.000Z' }

  it('records a section given a hostname', async () => {
    mocks.setSectionDomain.mockResolvedValue({
      ok: true,
      sectionDomains: { help: { hostname: 'help.acme.example', verifiedAt: null } },
    })
    await setSectionDomainFn({ data: { section: 'help', hostname: 'help.acme.example' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'section_domain.changed',
      target: { type: 'section_domain', id: 'help' },
      after: { hostname: 'help.acme.example' },
    })
  })

  it('records a cleared section with no hostname', async () => {
    mocks.setSectionDomain.mockResolvedValue({ ok: true, sectionDomains: {} })
    await setSectionDomainFn({ data: { section: 'help', hostname: null } })
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'section_domain.changed',
      target: { type: 'section_domain', id: 'help' },
      after: { hostname: null },
    })
  })

  it('records nothing for a refused hostname', async () => {
    mocks.setSectionDomain.mockResolvedValue({ ok: false, code: 'SECTION_DOMAIN_TAKEN' })
    await setSectionDomainFn({ data: { section: 'help', hostname: 'status.acme.example' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records a check that confirms the hostname', async () => {
    mocks.verifySectionDomain.mockResolvedValue({
      ok: true,
      sectionDomains: { help: verified },
      status: null,
    })
    await verifySectionDomainFn({ data: { section: 'help' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'section_domain.verified',
      target: { type: 'section_domain', id: 'help' },
      after: { hostname: 'help.acme.example' },
    })
  })

  it.each([
    ['still unverified', { hostname: 'help.acme.example', verifiedAt: null }],
    ['marked as unconfirmed', { ...verified, unconfirmedSince: '2026-02-01T00:00:00.000Z' }],
  ])('records nothing for a check that leaves the hostname %s', async (_label, entry) => {
    mocks.verifySectionDomain.mockResolvedValue({
      ok: true,
      sectionDomains: { help: entry },
      status: null,
    })
    await verifySectionDomainFn({ data: { section: 'help' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing for a refused check', async () => {
    mocks.verifySectionDomain.mockResolvedValue({ ok: false, code: 'SECTION_DOMAIN_NOT_SET' })
    await verifySectionDomainFn({ data: { section: 'help' } })
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
