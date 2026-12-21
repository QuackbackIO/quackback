// @vitest-environment node
/**
 * Provider sign-in goes through the redirect flow only, asked of the real
 * `/sign-in/social` and `/link-social` on the production auth instance.
 *
 * The sign-in library also accepts an ID token posted straight to those two
 * endpoints. Nothing in this app uses that form: every provider sign-in starts
 * with a redirect and completes on the provider's callback. So a body carrying
 * an ID token is refused before the library reads it, for an identity provider
 * the workspace set up and for a built-in one alike.
 *
 * The token here is a real one: signed by the provider's key, for this client,
 * unexpired. A refusal is therefore the rule and not a bad token, and the
 * redirect start beside it shows the endpoint itself still answers.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import { createId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { account, eq, oauthResource, session, settings, user } from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://id-token-sign-in.example'
  process.env.SECRET_KEY = 'test-secret-key-for-id-token-sign-in-0123456789'
})

const ISSUER = 'https://idp.example'
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`
const PROVIDER_ID = 'oidc_acme'
const CLIENT_ID = 'client-1'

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
    /** The provider's published documents, by URL. Filled in `beforeAll`. */
    idp: new Map<string, unknown>(),
  }
})

vi.mock('@/lib/server/logger', () => ({ logger: hoisted.log }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => new Headers(),
}))
// One identity provider is set up, with its secret saved. Everything else
// about the instance is production's.
vi.mock('@/lib/server/domains/settings/identity-providers.service', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('@/lib/server/domains/settings/identity-providers.service')
    >()
  const provider = {
    id: 'idp_acme',
    registrationId: 'oidc_acme',
    label: 'Acme SSO',
    kind: 'other',
    discoveryUrl: 'https://idp.example/.well-known/openid-configuration',
    authorizationUrl: null,
    tokenUrl: null,
    userInfoUrl: null,
    jwksUri: null,
    issuer: null,
    clientId: 'client-1',
    scopes: null,
    prompt: null,
    tokenEndpointAuthMethod: null,
    idTokenNonce: null,
    enabled: true,
    configured: true,
    autoCreateUsers: true,
    autoProvisionRole: null,
    claimMapping: null,
    redirectStyle: 'current',
    showButton: true,
    logoKey: null,
    logoUrl: null,
    detailsChangedAt: null,
    lastSuccessfulTestAt: null,
    domains: [],
  }
  return { ...real, listIdentityProviders: async () => [provider] }
})
vi.mock(
  '@/lib/server/domains/platform-credentials/platform-credential.service',
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import('@/lib/server/domains/platform-credentials/platform-credential.service')
      >()
    return {
      ...real,
      getConfiguredIntegrationTypes: async () =>
        new Set([...(await real.getConfiguredIntegrationTypes()), 'auth_oidc_acme']),
      getPlatformCredentials: async (type: string, ...rest: unknown[]) =>
        type === 'auth_oidc_acme'
          ? {
              clientId: 'client-1',
              clientSecret: 'client-secret',
              discoveryUrl: 'https://idp.example/.well-known/openid-configuration',
            }
          : (real.getPlatformCredentials as (...args: unknown[]) => Promise<unknown>)(
              type,
              ...rest
            ),
    }
  }
)
// The guarded fetch resolves DNS before it connects. The provider here is
// answered from memory, by the same documents the library's own fetch gets.
vi.mock('@/lib/server/content/ssrf-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: async (url: string) =>
    hoisted.idp.has(url)
      ? Response.json(hoisted.idp.get(url))
      : new Response('not found', { status: 404 }),
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id }).from(user).limit(0)
    await db.select({ id: session.id }).from(session).limit(0)
    await db.select({ id: account.id }).from(account).limit(0)
  },
})

const HOST = 'id-token-sign-in.example'
const ORIGIN = `https://${HOST}`

const suffix = () => Math.random().toString(36).slice(2, 10)

let signingKey: CryptoKey

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true })
  signingKey = pair.privateKey
  const jwk = await exportJWK(pair.publicKey)
  jwk.kid = 'key-1'
  jwk.alg = 'RS256'
  hoisted.idp.set(DISCOVERY_URL, {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    userinfo_endpoint: `${ISSUER}/userinfo`,
    jwks_uri: `${ISSUER}/jwks`,
    id_token_signing_alg_values_supported: ['RS256'],
  })
  hoisted.idp.set(`${ISSUER}/jwks`, { keys: [jwk] })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      return hoisted.idp.has(url)
        ? Response.json(hoisted.idp.get(url))
        : new Response('not found', { status: 404 })
    })
  )
})

afterAll(() => {
  vi.unstubAllGlobals()
})

/** An ID token the provider would issue to this client for this person. */
function signIdToken(email: string): Promise<string> {
  return new SignJWT({ email, email_verified: true, name: 'Person' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(ISSUER)
    .setAudience(CLIENT_ID)
    .setSubject(`sub-${email}`)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(signingKey)
}

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const auth = await getAuth()
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: 'POST',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  )
}

describe.skipIf(!fixture.available)('an ID token posted to the sign-in endpoints', () => {
  let email: string

  async function usersWith(address: string) {
    return testDb.select({ id: user.id }).from(user).where(eq(user.email, address))
  }

  beforeEach(async () => {
    await fixture.begin()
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
    email = `person-${suffix()}@example.com`
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  // The control: the provider is registered and its redirect flow starts, so
  // the refusals below are about the ID token and not a missing provider.
  it('still starts the redirect flow for the same provider', async () => {
    const res = await post('/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/' })

    expect(res.status).toBe(200)
    const body = (await res.json()) as { url?: string; redirect?: boolean }
    expect(body.redirect).toBe(true)
    expect(new URL(body.url ?? '').origin).toBe(ISSUER)
  })

  it('refuses to sign in with one, and opens no account or session', async () => {
    const res = await post('/sign-in/social', {
      provider: PROVIDER_ID,
      idToken: { token: await signIdToken(email) },
    })

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code?: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('set-auth-token')).toBeNull()
    expect(await usersWith(email)).toEqual([])
  })

  it('refuses to sign an existing account in with one', async () => {
    const userId = createId('user') as UserId
    await testDb.insert(user).values({ id: userId, name: 'Person', email, emailVerified: true })

    const res = await post('/sign-in/social', {
      provider: PROVIDER_ID,
      idToken: { token: await signIdToken(email) },
    })

    expect(res.status).toBe(404)
    expect(
      await testDb.select({ id: session.id }).from(session).where(eq(session.userId, userId))
    ).toEqual([])
    expect(
      await testDb.select({ id: account.id }).from(account).where(eq(account.userId, userId))
    ).toEqual([])
  })

  it('refuses one whatever provider it names', async () => {
    const res = await post('/sign-in/social', {
      provider: 'google',
      idToken: { token: await signIdToken(email) },
    })

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code?: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED')
  })

  it('refuses to link a provider to a signed-in account with one', async () => {
    const auth = await getAuth()
    const ctx = await auth.$context
    const userId = createId('user') as UserId
    await testDb.insert(user).values({ id: userId, name: 'Person', email, emailVerified: true })
    const created = await ctx.internalAdapter.createSession(userId)

    const res = await post(
      '/link-social',
      { provider: PROVIDER_ID, idToken: { token: await signIdToken(email) } },
      { authorization: `Bearer ${created.token}` }
    )

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code?: string }).code).toBe('ID_TOKEN_NOT_SUPPORTED')
    expect(
      await testDb.select({ id: account.id }).from(account).where(eq(account.userId, userId))
    ).toEqual([])
  })
})
