// @vitest-environment node
/**
 * "Require SSO" at the real `/magic-link/verify`, against Postgres and the
 * production auth instance.
 *
 * An address at a domain that requires SSO signs in through that domain's
 * provider. The send side refuses to mail such an address a sign-in link, and
 * the verify side holds every link to the same rule, whichever way it was
 * minted and whenever the domain was set to require SSO. Recovery-code links
 * are the exception, since they are the way in when the provider is
 * unavailable.
 *
 * Each refusal is paired with the case that signs in, so a refusal is evidence
 * of the rule and not of a link that could never have worked.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, oauthResource, session, settings, user, verification } from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://magic-link-sso.example'
  process.env.SECRET_KEY = 'test-secret-key-for-magic-link-sso-0123456789ab'
})

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const hoisted = vi.hoisted(() => {
  const log: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'child') return () => log
        if (prop === 'level') return 'info'
        if (prop === 'isLevelEnabled') return () => true
        if (prop === 'then') return undefined
        return () => undefined
      },
    }
  )
  return {
    log,
    // The workspace's identity providers as sign-in reads them: one provider
    // that owns acme.com (reserved names such as `.example` are never
    // verifiable domains, so they cannot stand in here). Each test sets
    // whether the domain requires SSO and whether the provider is registered.
    sso: { enforced: false, registered: true },
  }
})

vi.mock('@/lib/server/logger', () => ({ logger: hoisted.log }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => new Headers(),
}))
vi.mock('@/lib/server/auth/sso-managed-email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/auth/sso-managed-email')>()),
  loadSsoDomains: async () => ({
    providers: [
      {
        id: 'idp_acme',
        registrationId: 'oidc_acme',
        showButton: false,
        domains: [
          {
            name: 'acme.com',
            enforced: hoisted.sso.enforced,
            verifiedAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ],
    registered: new Set(hoisted.sso.registered ? ['oidc_acme'] : []),
  }),
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id }).from(user).limit(0)
    await db.select({ identifier: verification.identifier }).from(verification).limit(0)
  },
})

const HOST = 'magic-link-sso.example'
const ORIGIN = `https://${HOST}`
const INVITE_PATH = '/complete-signup/invite_01h455vb4pex5vsknk084sn02q'
const PORTAL_INVITE_PATH = '/portal-invite/invite_01h455vb4pex5vsknk084sn02q'

const suffix = () => Math.random().toString(36).slice(2, 10)

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

type Purpose = 'email-signin' | 'recovery'

describe.skipIf(!fixture.available)('Require SSO at the magic-link verifier', () => {
  let managed: string
  let elsewhere: string

  async function seedUser(email: string): Promise<UserId> {
    const id = createId('user') as UserId
    await testDb.insert(user).values({ id, name: 'Person', email, emailVerified: true })
    return id
  }

  async function mint(email: string, callbackPath: string, purpose?: Purpose) {
    const { mintMagicLinkUrl } = await import('@/lib/server/auth/magic-link-mint')
    return mintMagicLinkUrl({ email, callbackPath, portalUrl: ORIGIN, purpose })
  }

  /** Redeem a minted link exactly as the emailed URL names it. */
  async function verify(minted: { url: string }): Promise<Response> {
    const auth = await getAuth()
    const link = new URL(minted.url)
    const target = new URL(`${ORIGIN}/api/auth/magic-link/verify`)
    for (const key of ['token', 'callbackURL', 'errorCallbackURL']) {
      const value = link.searchParams.get(key)
      if (value) target.searchParams.set(key, value)
    }
    return auth.handler(new Request(target, { headers: { host: HOST } }))
  }

  function signedIn(res: Response): boolean {
    const location = res.headers.get('location') ?? ''
    return !location.includes('error=') && !!res.headers.get('set-auth-token')
  }

  /** Where a refusal sends the browser, as the sign-in form reads it. */
  function landing(res: Response) {
    const url = new URL(res.headers.get('location') ?? '', ORIGIN)
    return {
      path: url.pathname,
      auth: url.searchParams.get('auth'),
      error: url.searchParams.get('error'),
      callbackUrl: url.searchParams.get('callbackUrl'),
    }
  }

  async function rowsFor(token: string) {
    return testDb
      .select({ identifier: verification.identifier })
      .from(verification)
      .where(eq(verification.identifier, `magic-link:${token}`))
  }

  async function sessionsOf(userId: UserId) {
    return testDb.select({ id: session.id }).from(session).where(eq(session.userId, userId))
  }

  beforeEach(async () => {
    await fixture.begin()
    hoisted.sso = { enforced: false, registered: true }
    await ensureMcpOauthResource({
      db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResource,
      identifier: `${ORIGIN}/api/mcp`,
      allowedScopes: API_KEY_SCOPES,
    })
    const [existing] = await testDb.select({ id: settings.id }).from(settings).limit(1)
    const authConfig = JSON.stringify({ oauth: { password: true, magicLink: true } })
    if (existing) {
      await testDb.update(settings).set({ authConfig }).where(eq(settings.id, existing.id))
    } else {
      await testDb.insert(settings).values({
        id: createId('workspace'),
        name: 'Acme',
        slug: `acme-${suffix()}`,
        createdAt: new Date(),
        authConfig,
      })
    }
    managed = `person-${suffix()}@acme.com`
    elsewhere = `person-${suffix()}@example.com`
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('a domain that requires SSO', () => {
    it.each([
      ['a team invitation', INVITE_PATH],
      ['a portal invitation', PORTAL_INVITE_PATH],
    ])(
      'sends %s link to the sign-in form, carrying the invitation',
      async (_name, callbackPath) => {
        const userId = await seedUser(managed)
        const minted = await mint(managed, callbackPath)
        hoisted.sso.enforced = true

        const res = await verify(minted)

        expect(signedIn(res)).toBe(false)
        expect(landing(res)).toEqual({
          path: '/',
          auth: 'signin',
          error: 'verified_domain_requires_sso',
          callbackUrl: callbackPath,
        })
        expect(await sessionsOf(userId)).toHaveLength(0)
        // Left for its own expiry, so the link works again if the rule is lifted.
        expect(await rowsFor(minted.token)).toHaveLength(1)
      }
    )

    it('refuses the invitation link made by the team invitation mint', async () => {
      const { generateInvitationMagicLink } =
        await import('@/lib/server/functions/invitation-magic-link')
      const userId = await seedUser(managed)
      hoisted.sso.enforced = true
      const minted = await generateInvitationMagicLink(managed, INVITE_PATH, ORIGIN)

      const res = await verify(minted)

      expect(signedIn(res)).toBe(false)
      expect(landing(res).error).toBe('verified_domain_requires_sso')
      expect(await sessionsOf(userId)).toHaveLength(0)
    })

    it('refuses an email sign-in link mailed before the domain required SSO', async () => {
      const userId = await seedUser(managed)
      const minted = await mint(managed, '/admin', 'email-signin')
      hoisted.sso.enforced = true

      const res = await verify(minted)

      expect(signedIn(res)).toBe(false)
      expect(landing(res)).toMatchObject({
        error: 'verified_domain_requires_sso',
        callbackUrl: '/admin',
      })
      expect(await sessionsOf(userId)).toHaveLength(0)
    })

    it('opens no account for an address that has none', async () => {
      const minted = await mint(managed, PORTAL_INVITE_PATH)
      hoisted.sso.enforced = true

      const res = await verify(minted)

      expect(signedIn(res)).toBe(false)
      expect(
        await testDb.select({ id: user.id }).from(user).where(eq(user.email, managed))
      ).toEqual([])
    })

    it('carries no destination that leaves the site', async () => {
      await seedUser(managed)
      const minted = await mint(managed, '/admin')
      hoisted.sso.enforced = true
      const auth = await getAuth()
      const query = new URLSearchParams({ token: minted.token, callbackURL: '//elsewhere.example' })

      const res = await auth.handler(
        new Request(`${ORIGIN}/api/auth/magic-link/verify?${query.toString()}`, {
          headers: { host: HOST },
        })
      )

      expect(landing(res)).toEqual({
        path: '/',
        auth: 'signin',
        error: 'verified_domain_requires_sso',
        callbackUrl: null,
      })
    })

    it('signs in with a recovery-code link', async () => {
      const userId = await seedUser(managed)
      hoisted.sso.enforced = true
      const minted = await mint(managed, '/admin', 'recovery')

      expect(signedIn(await verify(minted))).toBe(true)
      expect(await sessionsOf(userId)).toHaveLength(1)
    })

    it('signs in an address at another domain', async () => {
      const userId = await seedUser(elsewhere)
      hoisted.sso.enforced = true
      const minted = await mint(elsewhere, INVITE_PATH)

      expect(signedIn(await verify(minted))).toBe(true)
      expect(await sessionsOf(userId)).toHaveLength(1)
    })

    it('signs in while the provider that owns the domain is not registered', async () => {
      const userId = await seedUser(managed)
      hoisted.sso = { enforced: true, registered: false }
      const minted = await mint(managed, INVITE_PATH)

      expect(signedIn(await verify(minted))).toBe(true)
      expect(await sessionsOf(userId)).toHaveLength(1)
    })
  })

  describe('a verified domain that does not require SSO', () => {
    it.each([
      ['an invitation', INVITE_PATH, undefined],
      ['an email sign-in', '/roadmap', 'email-signin' as const],
      ['a recovery-code', '/admin', 'recovery' as const],
    ])('signs in with %s link', async (_name, callbackPath, purpose) => {
      const userId = await seedUser(managed)
      const minted = await mint(managed, callbackPath, purpose)

      expect(signedIn(await verify(minted))).toBe(true)
      expect(await sessionsOf(userId)).toHaveLength(1)
    })

    it('opens an account for an invited address that has none', async () => {
      const minted = await mint(managed, PORTAL_INVITE_PATH)

      expect(signedIn(await verify(minted))).toBe(true)
    })
  })
})
