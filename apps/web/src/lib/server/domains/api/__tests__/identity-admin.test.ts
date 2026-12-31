import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { domainDetail, verify } from '../domains'
import { providers, getProvider, domains } from '../identity-admin'

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  workspace: vi.fn(),
  detail: vi.fn(),
  proof: vi.fn(),
}))
vi.mock('../../settings/identity-providers.service', () => ({ listIdentityProviders: mock.list }))
vi.mock('../../settings/identity-provider-accounts', () => ({ countProviderAccounts: () => 3 }))
vi.mock('../../settings/settings.service', () => ({ getWorkspaceSettings: mock.workspace }))
vi.mock('../../domain-proof/domains-overview', () => ({
  getDomainDetail: mock.detail,
  listAddedDomainSummaries: vi.fn(),
  listSendingDomainSummaries: vi.fn(),
}))
vi.mock('../../domain-proof/domains.service', () => ({ checkDomainOwnership: mock.proof }))

describe('identity administration responses', () => {
  beforeEach(() => vi.clearAllMocks())

  it('omits test sign-ins and internal fields from both provider views, and only returns pending DNS records', async () => {
    const id = createId('identity_provider')
    const domain = {
      id: createId('domain'),
      providerId: id,
      name: 'demo.example.com',
      verifiedAt: '2026-02-01T00:00:00.000Z',
      verificationToken: 'retired-proof',
      enforced: true,
    }
    const pending = {
      ...domain,
      id: createId('domain'),
      name: 'pending.example.com',
      enforced: false,
      verifiedAt: null,
      verificationToken: 'current-proof',
    }
    const rows = [domain, pending]
    mock.workspace.mockResolvedValue({ verifiedDomains: rows })
    mock.list.mockResolvedValue([
      {
        id,
        registrationId: 'work',
        label: 'Work',
        domains: rows,
        lastTestCapture: { claims: { email: 'synthetic@example.com' } },
        internalNote: 'hidden',
      },
    ])
    const [list, detail, records] = await Promise.all([providers(), getProvider(id), domains()])
    expect(list).toHaveLength(1)
    for (const value of [list[0], detail]) {
      expect(value).toMatchObject({ id, registrationId: 'work', label: 'Work', domains: records })
      expect(value).not.toHaveProperty('lastTestCapture')
      expect(value).not.toHaveProperty('internalNote')
    }
    expect(detail.linkedIdentities).toBe(3)
    expect(records[0].record).toBeNull()
    expect(records[1].record?.value).toContain('current-proof')
    for (const row of records) expect(row).not.toHaveProperty('verificationToken')
    expect(JSON.stringify([list, detail, records])).not.toContain('retired-proof')
  })

  it('requires both personal access scope and auth.manage to identify SSO as the source of domain proof', async () => {
    const { AUTH_MANAGE, SETTINGS_MANAGE } = PERMISSIONS
    const name = 'demo.example.com'
    const url = new URL('https://api.example.com/?name=' + name)
    const settingsOnly = personalContext(['write:settings'], SETTINGS_MANAGE, AUTH_MANAGE)
    const accessOnly = personalContext(['write:settings', 'read:access'], SETTINGS_MANAGE)
    const allowed = personalContext(['write:settings', 'read:access'], SETTINGS_MANAGE, AUTH_MANAGE)
    const workspace = { ...allowed, apiKey: { ...allowed.apiKey, kind: 'workspace' as const } }
    mock.proof.mockResolvedValue({ ok: true, via: 'sso' })
    for (const auth of [settingsOnly, accessOnly, workspace, allowed]) {
      await domainDetail(auth, url)
      const permissions = mock.detail.mock.lastCall?.[1] as string[]
      expect(permissions).toContain(SETTINGS_MANAGE)
      expect(permissions.includes(AUTH_MANAGE)).toBe(auth === allowed)
      expect(await verify(auth, { name }, new Headers())).toEqual({
        name,
        verified: true,
        via: auth === allowed ? 'sso' : 'workspace',
      })
    }
  })
})
