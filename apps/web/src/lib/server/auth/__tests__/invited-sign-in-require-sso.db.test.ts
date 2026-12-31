// @vitest-environment node
/**
 * A newly invited teammate at a domain that requires SSO, whose provider is
 * set not to create accounts, against Postgres and the production auth
 * instance with that provider registered.
 *
 * The invitation link is refused for the address, and the provider creates no
 * account, so the refused link opens the account itself: no session, address
 * unverified. The provider's sign-in then vouches for the account and links to
 * it. Every step runs through the real endpoints: `/magic-link/verify`,
 * `/sign-in/social` and the provider callback. Only the provider's own token
 * and userinfo endpoints are stood in for.
 *
 * Each case that opens an account is paired with one that does not, so a
 * sign-in is evidence of the rule and not of a provider that lets anyone in.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  account,
  eq,
  invitation,
  oauthResource,
  principal,
  session,
  settings,
  user,
  verification,
} from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://invited-sso.example'
  process.env.SECRET_KEY = 'test-secret-key-for-invited-sso-0123456789abcdef'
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
    /** Whether acme.com requires SSO, read on every request. */
    enforced: true,
    /** What the provider's userinfo endpoint answers for the next sign-in. */
    profile: null as Record<string, unknown> | null,
  }
})

const IDP = 'https://idp.acme.example'
const REGISTRATION_ID = 'oidc_acme'

vi.mock('@/lib/server/logger', () => ({ logger: hoisted.log }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => new Headers(),
}))

// One identity provider: it owns acme.com (reserved names such as `.example`
// are never verifiable domains, so they cannot stand in here) and does not
// create accounts.
vi.mock('@/lib/server/domains/settings/identity-providers.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/settings/identity-providers.service')
  >()),
  listIdentityProviders: async () => [
    {
      id: 'idp_acme',
      registrationId: 'oidc_acme',
      label: 'Acme SSO',
      kind: 'other',
      discoveryUrl: null,
      authorizationUrl: 'https://idp.acme.example/authorize',
      tokenUrl: 'https://idp.acme.example/token',
      userInfoUrl: 'https://idp.acme.example/userinfo',
      jwksUri: null,
      issuer: null,
      clientId: 'acme-client',
      scopes: null,
      prompt: null,
      tokenEndpointAuthMethod: null,
      idTokenNonce: null,
      enabled: true,
      configured: true,
      autoCreateUsers: false,
      autoProvisionRole: null,
      claimMapping: null,
      redirectStyle: 'current',
      showButton: false,
      logoKey: null,
      logoUrl: null,
      detailsChangedAt: null,
      lastSuccessfulTestAt: null,
      lastTestCapture: null,
      createdAt: '2026-01-01T00:00:00Z',
      domains: [
        { name: 'acme.com', enforced: hoisted.enforced, verifiedAt: '2026-01-01T00:00:00Z' },
      ],
      visibility: 'routed',
    },
  ],
  getIdentityProviderCredentials: async () => ({
    clientId: 'acme-client',
    clientSecret: 'acme-secret',
    discoveryUrl: '',
  }),
}))
vi.mock('@/lib/server/auth/registered-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/auth/registered-providers')>()),
  isSsoLive: async () => true,
  getConfiguredOidcProviderIds: async () => new Set(['oidc_acme']),
  getRegisteredOidcProviderIds: async () => new Set(['oidc_acme']),
}))
// The provider's userinfo endpoint, reached through the guarded fetch.
vi.mock('@/lib/server/content/ssrf-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: async (url: string) =>
    url === 'https://idp.acme.example/userinfo' && hoisted.profile
      ? Response.json(hoisted.profile)
      : new Response('not found', { status: 404 }),
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id }).from(user).limit(0)
    await db.select({ id: invitation.id }).from(invitation).limit(0)
    await db.select({ identifier: verification.identifier }).from(verification).limit(0)
  },
})

const HOST = 'invited-sso.example'
const ORIGIN = `https://${HOST}`
const DAY_MS = 24 * 60 * 60 * 1000

const suffix = () => Math.random().toString(36).slice(2, 10)

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

/** `name=value` pairs of every cookie a response sets, as a request sends them. */
function cookiesOf(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

describe.skipIf(!fixture.available)(
  'an invited teammate at a domain that requires SSO, provider account creation off',
  () => {
    let invitee: string
    let inviterId: UserId

    async function seedUser(email: string, opts: { verified?: boolean } = {}): Promise<UserId> {
      const id = createId('user') as UserId
      await testDb
        .insert(user)
        .values({ id, name: 'Person', email, emailVerified: opts.verified ?? true })
      return id
    }

    async function invite(
      email: string,
      opts: { kind?: 'team' | 'portal'; status?: string; expiresAt?: Date } = {}
    ) {
      const id = createId('invite')
      await testDb.insert(invitation).values({
        id,
        email,
        name: 'Sam Invited',
        role: 'member',
        kind: opts.kind ?? 'team',
        status: opts.status ?? 'pending',
        expiresAt: opts.expiresAt ?? new Date(Date.now() + 7 * DAY_MS),
        inviterId,
      })
      const path = opts.kind === 'portal' ? `/portal-invite/${id}` : `/complete-signup/${id}`
      const { generateInvitationMagicLink } =
        await import('@/lib/server/functions/invitation-magic-link')
      const minted = await generateInvitationMagicLink(email, path, ORIGIN)
      return { id, path, minted }
    }

    /** Follow an emailed link exactly as its URL names it. */
    async function follow(minted: { url: string }): Promise<Response> {
      const auth = await getAuth()
      const link = new URL(minted.url)
      const target = new URL(`${ORIGIN}/api/auth/magic-link/verify`)
      for (const key of ['token', 'callbackURL', 'errorCallbackURL']) {
        const value = link.searchParams.get(key)
        if (value) target.searchParams.set(key, value)
      }
      return auth.handler(new Request(target, { headers: { host: HOST } }))
    }

    /**
     * Sign in through the provider as the person `profile` describes: start at
     * `/sign-in/social`, then come back to the callback with the state the
     * authorize URL carried.
     */
    async function signInWithProvider(
      profile: Record<string, unknown>,
      callbackURL: string
    ): Promise<Response> {
      hoisted.profile = profile
      const auth = await getAuth()
      const started = await auth.handler(
        new Request(`${ORIGIN}/api/auth/sign-in/social`, {
          method: 'POST',
          headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({
            provider: REGISTRATION_ID,
            callbackURL,
            errorCallbackURL: '/?auth=signin',
          }),
        })
      )
      expect(started.status).toBe(200)
      const { url } = (await started.json()) as { url: string }
      const authorize = new URL(url)
      expect(authorize.origin).toBe(IDP)
      const callback = new URL(authorize.searchParams.get('redirect_uri')!)
      callback.searchParams.set('code', 'code-from-idp')
      callback.searchParams.set('state', authorize.searchParams.get('state')!)
      return auth.handler(
        new Request(callback, { headers: { host: HOST, cookie: cookiesOf(started) } })
      )
    }

    function landing(res: Response) {
      const url = new URL(res.headers.get('location') ?? '', ORIGIN)
      return {
        path: url.pathname,
        error: url.searchParams.get('error'),
        callbackUrl: url.searchParams.get('callbackUrl'),
      }
    }

    /** Whether a response opened a session, by header or by cookie. */
    function opensSession(res: Response): boolean {
      return (
        !!res.headers.get('set-auth-token') ||
        res.headers.getSetCookie().some((c) => /session_token=[^;]/.test(c))
      )
    }

    async function accountOf(email: string) {
      const [row] = await testDb
        .select({ id: user.id, verified: user.emailVerified, name: user.name })
        .from(user)
        .where(eq(user.email, email))
      if (!row) return null
      const sessions = await testDb
        .select({ id: session.id })
        .from(session)
        .where(eq(session.userId, row.id))
      const linked = await testDb
        .select({ providerId: account.providerId, accountId: account.accountId })
        .from(account)
        .where(eq(account.userId, row.id))
      const [member] = await testDb
        .select({ role: principal.role })
        .from(principal)
        .where(eq(principal.userId, row.id))
      return { ...row, sessions: sessions.length, linked, role: member?.role ?? null }
    }

    beforeEach(async () => {
      await fixture.begin()
      hoisted.enforced = true
      hoisted.profile = null
      // The provider's token endpoint. The identity comes from userinfo.
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (url === `${IDP}/token`) {
            return Response.json({ access_token: 'access-from-idp', token_type: 'Bearer' })
          }
          return new Response('not found', { status: 404 })
        })
      )
      await ensureMcpOauthResource({
        db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
        table: oauthResource,
        identifier: `${ORIGIN}/api/mcp`,
        allowedScopes: API_KEY_SCOPES,
      })
      // An invitation-only workspace: nobody gets an account without one.
      const [existing] = await testDb.select({ id: settings.id }).from(settings).limit(1)
      const authConfig = JSON.stringify({
        oauth: { password: true, magicLink: true },
        openSignup: false,
      })
      const portalConfig = JSON.stringify({ openSignup: false })
      if (existing) {
        await testDb
          .update(settings)
          .set({ authConfig, portalConfig })
          .where(eq(settings.id, existing.id))
      } else {
        await testDb.insert(settings).values({
          id: createId('workspace'),
          name: 'Acme',
          slug: `acme-${suffix()}`,
          createdAt: new Date(),
          authConfig,
          portalConfig,
        })
      }
      inviterId = await seedUser(`admin-${suffix()}@example.com`)
      invitee = `sam-${suffix()}@acme.com`
    })
    afterEach(async () => {
      vi.unstubAllGlobals()
      await fixture.rollback()
    })
    afterAll(fixture.close)

    it('signs the invitee in through the provider after they follow the invitation', async () => {
      const { path, minted } = await invite(invitee)

      const refused = await follow(minted)

      // The link itself signs nobody in. It sends them to the provider.
      expect(opensSession(refused)).toBe(false)
      expect(landing(refused)).toEqual({
        path: '/',
        error: 'verified_domain_requires_sso',
        callbackUrl: path,
      })
      expect(await accountOf(invitee)).toEqual({
        id: expect.any(String),
        verified: false,
        name: 'Sam Invited',
        sessions: 0,
        linked: [],
        role: 'user',
      })

      const signedIn = await signInWithProvider({ sub: 'sam-at-idp', email: invitee }, path)

      expect(landing(signedIn)).toMatchObject({ path, error: null })
      expect(opensSession(signedIn)).toBe(true)
      expect(await accountOf(invitee)).toMatchObject({
        verified: true,
        sessions: 1,
        linked: [{ providerId: REGISTRATION_ID, accountId: 'sam-at-idp' }],
      })
    })

    it('opens one account however many times the invitation is followed', async () => {
      const { minted } = await invite(invitee)

      const first = await follow(minted)
      const second = await follow(minted)

      for (const res of [first, second]) {
        expect(opensSession(res)).toBe(false)
        expect(landing(res).error).toBe('verified_domain_requires_sso')
      }
      expect(
        await testDb.select({ id: user.id }).from(user).where(eq(user.email, invitee))
      ).toHaveLength(1)
      expect((await accountOf(invitee))?.sessions).toBe(0)
    })

    // The control for the first case: the same invitee, provider and sign-in,
    // without the invitation having been followed.
    it('the provider alone opens no account for the invitee', async () => {
      const { path } = await invite(invitee)

      const res = await signInWithProvider({ sub: 'sam-at-idp', email: invitee }, path)

      expect(opensSession(res)).toBe(false)
      expect(landing(res).error).toBe('signup_disabled')
      expect(await accountOf(invitee)).toBeNull()
    })

    it('opens no account for an address nobody invited', async () => {
      const { mintMagicLinkUrl } = await import('@/lib/server/auth/magic-link-mint')
      const minted = await mintMagicLinkUrl({
        email: invitee,
        callbackPath: '/admin',
        portalUrl: ORIGIN,
      })

      const refused = await follow(minted)

      expect(opensSession(refused)).toBe(false)
      expect(landing(refused).error).toBe('verified_domain_requires_sso')
      expect(await accountOf(invitee)).toBeNull()

      const res = await signInWithProvider({ sub: 'sam-at-idp', email: invitee }, '/admin')

      expect(opensSession(res)).toBe(false)
      expect(landing(res).error).toBe('signup_disabled')
      expect(await accountOf(invitee)).toBeNull()
    })

    it.each([
      ['a portal invitation', { kind: 'portal' as const }],
      ['a cancelled invitation', { status: 'canceled' }],
      ['an accepted invitation', { status: 'accepted' }],
      ['an expired invitation', { expiresAt: new Date(Date.now() - DAY_MS) }],
    ])('opens no account for %s', async (_name, opts) => {
      const { minted } = await invite(invitee, opts)

      const refused = await follow(minted)

      expect(opensSession(refused)).toBe(false)
      expect(landing(refused).error).toBe('verified_domain_requires_sso')
      expect(await accountOf(invitee)).toBeNull()
    })

    it('opens no account from a link that has expired', async () => {
      const { minted } = await invite(invitee)
      await testDb
        .update(verification)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(verification.identifier, `magic-link:${minted.token}`))

      const refused = await follow(minted)

      expect(opensSession(refused)).toBe(false)
      expect(await accountOf(invitee)).toBeNull()
    })

    it('refuses the link for an invitee who already has an account, and the provider signs them in', async () => {
      const userId = await seedUser(invitee)
      const { path, minted } = await invite(invitee)

      const refused = await follow(minted)

      expect(opensSession(refused)).toBe(false)
      expect(landing(refused)).toEqual({
        path: '/',
        error: 'verified_domain_requires_sso',
        callbackUrl: path,
      })
      expect(await accountOf(invitee)).toMatchObject({ id: userId, sessions: 0, linked: [] })

      const signedIn = await signInWithProvider({ sub: 'sam-at-idp', email: invitee }, path)

      expect(opensSession(signedIn)).toBe(true)
      expect(await accountOf(invitee)).toMatchObject({
        id: userId,
        sessions: 1,
        linked: [{ providerId: REGISTRATION_ID, accountId: 'sam-at-idp' }],
      })
    })

    it('leaves the invitation link to open the account when the domain does not require SSO', async () => {
      hoisted.enforced = false
      const { path, minted } = await invite(invitee)

      const res = await follow(minted)

      expect(opensSession(res)).toBe(true)
      expect(landing(res)).toMatchObject({ path, error: null })
      expect(await accountOf(invitee)).toMatchObject({ verified: true, sessions: 1 })
    })
  }
)
