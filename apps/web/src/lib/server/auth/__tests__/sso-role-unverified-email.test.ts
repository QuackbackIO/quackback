/**
 * A role that comes from the provider, and a provider that says the address it
 * signed in is not verified.
 *
 * Runs the whole `hooksAfter` composition against a mocked dependency graph,
 * so the rule is exercised where it is decided once and handed to both role
 * paths: the first-admin promotion and role provisioning.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeAuthConfig, makeWorkspace, makeVerifiedDomain } from './_helpers'

// Better-Auth's middleware factory is identity for the test - `hooksAfter`
// becomes the inner async function directly callable.
vi.mock('better-auth/api', () => ({
  createAuthMiddleware: (fn: (ctx: unknown) => Promise<void>) => fn,
}))

// Shared mutable principal role so that auto-provision's update is
// observed by the subsequent cleanup re-read. This is what a real DB
// would do - two consecutive findFirst calls bracketing an update see
// the new value.
const state = { role: 'user' as 'admin' | 'member' | 'user' | null }

const mockPrincipalFindFirst = vi.fn(async () =>
  state.role === null ? null : { role: state.role }
)
const mockUserFindFirst = vi.fn()
const mockAccountFindFirst = vi.fn()
const mockTxPrincipalFindFirst = vi.fn()
/**
 * The transaction's executor answers BY STATEMENT, as the real one does: the
 * advisory lock returns nothing, the provenance read returns a settings row.
 * `stamp: null` is an install nobody provisioned, which is the workspace shape
 * every case in this file is about.
 */
const mockTxExecute = vi.fn(async (statement?: { strings?: TemplateStringsArray }) => {
  const text = (statement?.strings ?? []).join('')
  if (!text.includes('cloud_workspace_key')) return undefined
  return [{ stamp_column: null, metadata: null }] as unknown as undefined
})
const mockTxUpdateSet = vi.fn((patch: { role?: 'admin' | 'member' | 'user' }) => {
  if (patch.role) state.role = patch.role
})
const mockUpdateSet = vi.fn((patch: { role?: 'admin' | 'member' | 'user' }) => {
  if (patch.role) state.role = patch.role
})
const mockSessionDelete = vi.fn(async () => undefined)
const mockDelete = vi.fn()
const mockGetWorkspaceSettings = vi.fn()
const mockGetPublicPortalConfig = vi.fn()
const mockRecordAuditEvent = vi.fn(async (_spec: unknown) => undefined)
const mockDeleteSessionCookie = vi.fn((_ctx: unknown) => undefined)
const mockHasPlatformCredentials = vi.fn(async (_type: string) => true)
const throwOnMetadataWrite = { value: false }

vi.mock('@/lib/server/db', () => {
  const tx = {
    execute: mockTxExecute,
    query: { principal: { findFirst: mockTxPrincipalFindFirst } },
    update: () => ({
      set: (patch: { role?: 'admin' | 'member' | 'user' }) => {
        mockTxUpdateSet(patch)
        return { where: async () => undefined }
      },
    }),
  }
  return {
    db: {
      transaction: async (fn: (tx: unknown) => Promise<void>) => fn(tx),
      query: {
        principal: { findFirst: mockPrincipalFindFirst },
        user: { findFirst: mockUserFindFirst },
        account: { findFirst: mockAccountFindFirst },
      },
      update: () => ({
        set: (patch: { role?: 'admin' | 'member' | 'user'; metadata?: string }) => {
          mockUpdateSet(patch)
          if (throwOnMetadataWrite.value && typeof patch.metadata === 'string') {
            throw new Error('claim-attribute db down')
          }
          return { where: async () => undefined }
        },
      }),
      select: () => ({ from: async () => [{ key: 'department', type: 'string' }] }),
      delete: (table: { __name: string }) => {
        mockDelete(table)
        if (table.__name === 'session') return { where: mockSessionDelete }
        return { where: async () => undefined }
      },
    },
    user: { __name: 'user', id: 'user.id', email: 'user.email' },
    principal: {
      __name: 'principal',
      id: 'principal.id',
      userId: 'principal.userId',
      role: 'principal.role',
      type: 'principal.type',
    },
    session: { __name: 'session', token: 'session.token', userId: 'session.userId' },
    account: { __name: 'account', userId: 'account.userId', providerId: 'account.providerId' },
    and: vi.fn((...parts: unknown[]) => ({ op: 'and', parts })),
    eq: vi.fn((col: unknown, val: unknown) => ({ op: 'eq', col, val })),
    desc: vi.fn((col: unknown) => ({ op: 'desc', col })),
    sql: (strings: TemplateStringsArray) => ({ strings }),
    userAttributeDefinitions: { __name: 'user_attribute_definitions' },
  }
})

// The auth hooks log through a child logger. Warnings are recorded so a case
// can assert on the one it expects.
const mockWarn = vi.hoisted(() => vi.fn((_ctx: unknown, _msg?: string) => undefined))
vi.mock('@/lib/server/logger', () => {
  const log: Record<string, unknown> = {
    warn: mockWarn,
    info: () => undefined,
    debug: () => undefined,
    error: () => undefined,
    child: () => log,
  }
  return { logger: log }
})

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getWorkspaceSettings: (...a: unknown[]) => mockGetWorkspaceSettings(...a),
  getPublicPortalConfig: (...a: unknown[]) => mockGetPublicPortalConfig(...a),
}))

vi.mock('@/lib/server/audit/log', () => ({
  recordAuditEvent: (spec: unknown) => mockRecordAuditEvent(spec),
}))

vi.mock('better-auth/cookies', () => ({
  deleteSessionCookie: (ctx: unknown) => mockDeleteSessionCookie(ctx),
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers(),
}))

vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  hasPlatformCredentials: (type: string) => mockHasPlatformCredentials(type),
}))

vi.mock('@/lib/server/auth/sso-secret', () => ({
  // The integration test runs full hooksAfter end-to-end; default to
  // "SSO viable" so the enforcement branches behave as in production.
  isSsoActuallyRegistered: async () => true,
}))

vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ features: { customOidcProvider: true } }),
  invalidateTierLimitsCache: () => {},
}))

// hooksAfter loads the provider registry on callback paths and
// threads it to the after-hooks. Mock both; derive the single owning
// provider 'sso' from the workspace's verified domains AND its ssoOidc config so
// the enforced / not-enforced scenarios carry through to
// handleCallbackPolicyCleanup, and so handleAutoProvisionAfter reads the
// provider's per-provider provisioning config (autoCreateUsers / role).
const mockListIdentityProviders = vi.fn(async () => {
  const workspace = (await mockGetWorkspaceSettings()) as
    | {
        verifiedDomains?: unknown[]
        authConfig?: {
          ssoOidc?: {
            enabled?: boolean
            autoCreateUsers?: boolean
            autoProvisionRole?: 'admin' | 'member' | 'user' | null
            attributeMapping?: unknown
          }
        }
      }
    | undefined
  const sso = workspace?.authConfig?.ssoOidc
  return [
    {
      id: 'idp_sso',
      registrationId: 'sso',
      enabled: sso?.enabled !== false,
      autoCreateUsers: sso?.autoCreateUsers ?? true,
      autoProvisionRole: sso?.autoProvisionRole ?? null,
      claimMapping: sso?.attributeMapping ? { role: sso.attributeMapping } : null,
      domains: workspace?.verifiedDomains ?? [],
    },
  ]
})
vi.mock('@/lib/server/domains/settings/identity-providers.service', () => ({
  listIdentityProviders: () => mockListIdentityProviders(),
}))
const mockGetRegisteredOidcProviderIds = vi.fn(async () => new Set(['sso']))
vi.mock('@/lib/server/auth/registered-providers', () => ({
  getRegisteredOidcProviderIds: () => mockGetRegisteredOidcProviderIds(),
}))

const { hooksAfter } = (await import('../hooks')) as unknown as {
  hooksAfter: (ctx: unknown) => Promise<void>
}

function ssoCallbackCtx(opts: { userId: string; email: string; token: string }) {
  return {
    path: '/oauth2/callback/:providerId',
    params: { providerId: 'sso' },
    body: {},
    context: {
      newSession: {
        user: { id: opts.userId, email: opts.email },
        session: { token: opts.token },
      },
    },
    setCookie: vi.fn(),
    redirect: vi.fn((url: string) => new Error(`REDIRECT:${url}`)),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  throwOnMetadataWrite.value = false
  state.role = 'user'
  mockTxPrincipalFindFirst.mockResolvedValue({ id: 'principal_existing_admin' })
  mockUserFindFirst.mockResolvedValue({ createdAt: new Date(Date.now() - 60 * 60_000) })
  mockGetPublicPortalConfig.mockResolvedValue({
    oauth: { password: true, magicLink: false },
  })
})

/**
 * A role that comes from the provider is applied unless the provider says the
 * address it signed in is not verified. Each refusal sits beside the sign-in
 * that differs only in that claim and does change the role.
 */
describe('hooksAfter: a provider that says the address is unverified changes no role', () => {
  type RoleRule = { whenContains: string; role: 'admin' | 'member' | 'user' }

  function provider(opts: { rules?: RoleRule[]; sync?: boolean } = {}) {
    return [
      {
        id: 'idp_sso',
        registrationId: 'sso',
        enabled: true,
        autoCreateUsers: true,
        autoProvisionRole: 'member',
        claimMapping:
          opts.rules || opts.sync
            ? {
                role: {
                  claimPath: 'groups',
                  rules: opts.rules ?? [],
                  syncOnEverySignIn: opts.sync === true,
                },
              }
            : null,
        domains: [{ name: 'acme.com', verifiedAt: '2026-05-01T00:00:00.000Z', enforced: false }],
      },
    ] as never
  }

  /** The stored ID token of the account that just signed in. */
  function signedInWith(claims: Record<string, unknown>) {
    const payload = Buffer.from(
      JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })
    ).toString('base64url')
    mockAccountFindFirst.mockResolvedValue({ idToken: `h.${payload}.s`, accountId: 'sub-1' })
  }

  const signIn = () =>
    hooksAfter(ssoCallbackCtx({ userId: 'user_new', email: 'alice@acme.com', token: 'tok' }))

  const roleWrites = () =>
    [...mockTxUpdateSet.mock.calls, ...mockUpdateSet.mock.calls]
      .map(([patch]) => patch.role)
      .filter((role) => role !== undefined)

  const unverifiedWarnings = () =>
    mockWarn.mock.calls.filter(
      ([ctx]) => (ctx as { code?: string } | null)?.code === 'sso_role_email_unverified'
    )

  beforeEach(() => {
    mockGetWorkspaceSettings.mockResolvedValue(
      makeWorkspace({
        authConfig: makeAuthConfig({
          ssoOidc: { autoCreateUsers: true, autoProvisionRole: 'member' },
        }),
        verifiedDomains: [makeVerifiedDomain('acme.com', false)],
      })
    )
    mockListIdentityProviders.mockResolvedValue(provider())
    state.role = 'user'
  })

  describe('the default role', () => {
    it.each([
      ['says the address is verified', { email_verified: true }],
      ['says nothing about the address', {}],
    ])('is granted when the provider %s', async (_name, claims) => {
      signedInWith(claims)

      await signIn()

      expect(roleWrites()).toEqual(['member'])
      expect(unverifiedWarnings()).toEqual([])
    })

    it.each([
      ['false', false],
      ['the string "false"', 'false'],
    ])('is not granted when email_verified is %s', async (_name, value) => {
      signedInWith({ email_verified: value })

      await signIn()

      expect(roleWrites()).toEqual([])
      expect(state.role).toBe('user')
      // The sign-in itself stands: the person is a portal user.
      expect(mockSessionDelete).not.toHaveBeenCalled()
    })

    it('logs one warning that names the account and provider, never the address', async () => {
      signedInWith({ email_verified: false })

      await signIn()

      expect(unverifiedWarnings()).toHaveLength(1)
      const [ctx] = unverifiedWarnings()[0]
      expect(ctx).toEqual({
        code: 'sso_role_email_unverified',
        user_id: 'user_new',
        provider_id: 'sso',
      })
      expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('alice@acme.com')
    })
  })

  describe('a role a rule maps', () => {
    const rules: RoleRule[] = [{ whenContains: 'owners', role: 'admin' }]

    it('is granted when the provider says nothing about the address', async () => {
      mockListIdentityProviders.mockResolvedValue(provider({ rules }))
      signedInWith({ groups: ['owners'] })

      await signIn()

      expect(roleWrites()).toEqual(['admin'])
    })

    it('is not granted when the provider says the address is unverified', async () => {
      mockListIdentityProviders.mockResolvedValue(provider({ rules }))
      signedInWith({ groups: ['owners'], email_verified: false })

      await signIn()

      expect(roleWrites()).toEqual([])
    })
  })

  describe('a role held already, with roles synced on every sign-in', () => {
    it('follows the provider when it says nothing about the address', async () => {
      mockListIdentityProviders.mockResolvedValue(provider({ sync: true }))
      state.role = 'admin'
      signedInWith({})

      await signIn()

      expect(roleWrites()).toEqual(['member'])
    })

    it('is kept when the provider says the address is unverified', async () => {
      mockListIdentityProviders.mockResolvedValue(provider({ sync: true }))
      state.role = 'admin'
      signedInWith({ email_verified: false })

      await signIn()

      expect(roleWrites()).toEqual([])
      expect(state.role).toBe('admin')
      expect(unverifiedWarnings()).toHaveLength(1)
    })
  })

  describe('the first admin of a workspace that has none', () => {
    beforeEach(() => {
      mockTxPrincipalFindFirst.mockResolvedValue(null)
    })

    it('is the first provider sign-in when the provider says nothing about the address', async () => {
      signedInWith({})

      await signIn()

      expect(roleWrites()).toEqual(['admin'])
    })

    it('is not a sign-in whose address the provider says is unverified', async () => {
      signedInWith({ email_verified: false })

      await signIn()

      expect(roleWrites()).toEqual([])
      expect(state.role).toBe('user')
    })
  })

  // Claims the resolver validated in this request carry its own answer, which
  // follows the source the address came from.
  describe('claims resolved in this request', () => {
    async function resolvedWith(
      claims: Record<string, unknown>,
      profile: { emailAssertedUnverified?: true }
    ) {
      const { stashResolvedClaims } = await import('../resolved-claims-stash')
      mockAccountFindFirst.mockResolvedValue({ idToken: null, accountId: 'sub-1' })
      stashResolvedClaims('sso', 'sub-1', { claims, profile: { generatedNames: [], ...profile } })
    }

    it('grant no role when the resolver recorded the address as unverified', async () => {
      await resolvedWith({}, { emailAssertedUnverified: true })

      await signIn()

      expect(roleWrites()).toEqual([])
      expect(unverifiedWarnings()).toHaveLength(1)
    })

    it('grant the role when the resolver did not, whatever a leftover claim says', async () => {
      await resolvedWith({ email_verified: false }, {})

      await signIn()

      expect(roleWrites()).toEqual(['member'])
    })
  })
})
