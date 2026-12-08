// @vitest-environment node
/**
 * Every HTTP endpoint of the production auth instance has a recorded guard.
 *
 * The sign-in library routes its own endpoints and each plugin's, so an
 * upgrade or a new plugin can add a route nobody looked at. This reads the
 * routes from the instance `getAuth()` builds (the same table its router is
 * built from) and holds them against `_auth-endpoint-guards.ts`:
 *
 * - a routed endpoint missing from the map fails, until someone records how
 *   it is guarded;
 * - a map entry that is no longer routed fails, so the map stays current;
 * - the guards that can be read off the instance are checked against it, so
 *   an entry cannot claim a guard the endpoint does not have.
 *
 * The instance is built with an identity provider set up, so the plugin that
 * only registers then is counted too.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { exportJWK, generateKeyPair } from 'jose'
import {
  freshSessionMiddleware,
  requestOnlySessionMiddleware,
  sensitiveSessionMiddleware,
  sessionMiddleware,
} from 'better-auth/api'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { oauthResource, user } from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'
import { HTTP_DISABLED_AUTH_PATHS } from '../http-disabled-paths'
import { inferProvider } from '../hooks'
import {
  AUTH_ENDPOINT_GUARDS,
  HANDLER_SESSION_PROBES,
  type AuthEndpointGuard,
} from './_auth-endpoint-guards'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://auth-endpoints.example'
  process.env.SECRET_KEY = 'test-secret-key-for-auth-endpoints-0123456789ab'
})

const ISSUER = 'https://idp.example'
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`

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
  },
})

const HOST = 'auth-endpoints.example'
const ORIGIN = `https://${HOST}`

const SESSION_MIDDLEWARES: unknown[] = [
  sessionMiddleware,
  sensitiveSessionMiddleware,
  freshSessionMiddleware,
  requestOnlySessionMiddleware,
]

interface RoutedEndpoint {
  /** `METHOD path`, the key the map uses. */
  key: string
  method: string
  path: string
  hasSessionMiddleware: boolean
}

type LibraryEndpoint = {
  path?: string
  options?: {
    method?: string | string[]
    use?: unknown[]
    metadata?: { SERVER_ONLY?: boolean }
  }
}

/**
 * The endpoints the instance routes, by the rule its router applies: an
 * endpoint with a path that is not marked server-only, once per method.
 */
function routedEndpoints(api: Record<string, LibraryEndpoint>): RoutedEndpoint[] {
  const routed: RoutedEndpoint[] = []
  for (const endpoint of Object.values(api)) {
    const options = endpoint?.options
    if (!options || !endpoint.path || options.metadata?.SERVER_ONLY) continue
    const hasSessionMiddleware = (options.use ?? []).some((m) => SESSION_MIDDLEWARES.includes(m))
    for (const method of [options.method ?? 'GET'].flat()) {
      routed.push({
        key: `${method} ${endpoint.path}`,
        method,
        path: endpoint.path,
        hasSessionMiddleware,
      })
    }
  }
  return routed.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * What a failure names. Locally, the endpoints. In CI, only how many: the
 * log is public, and which endpoints still need a decision is not for it.
 */
function named(keys: string[]): string {
  if (keys.length === 0) return 'none'
  if (process.env.CI) {
    return `${keys.length} endpoint(s). Run this test locally to see which.`
  }
  return keys.join(', ')
}

/** Whether the sign-in policy hooks name this path as a sign-in. */
function isSignInPath(path: string): boolean {
  return (
    inferProvider({
      path,
      body: { provider: 'provider', providerId: 'provider' },
      params: { id: 'provider', providerId: 'provider' },
    }) !== null
  )
}

/** The keys that are in one list and not the other. */
function difference(recorded: string[], actual: string[]): string[] {
  return [
    ...recorded.filter((key) => !actual.includes(key)),
    ...actual.filter((key) => !recorded.includes(key)),
  ].sort()
}

function keysGuardedBy(guard: AuthEndpointGuard): string[] {
  return Object.entries(AUTH_ENDPOINT_GUARDS)
    .filter(([, value]) => value === guard)
    .map(([key]) => key)
    .sort()
}

describe.skipIf(!fixture.available)('auth endpoint guards', () => {
  let routed: RoutedEndpoint[]
  let handler: (request: Request) => Promise<Response>
  let providerIds: string[]

  /** An unauthenticated request, as a browser on the workspace would send it. */
  function request(
    endpoint: Pick<RoutedEndpoint, 'method' | 'path'>,
    shape: { query?: Record<string, string>; body?: Record<string, unknown> } = {}
  ): Request {
    const url = new URL(`${ORIGIN}/api/auth${endpoint.path.replace(/:[A-Za-z]+/g, 'value')}`)
    for (const [name, value] of Object.entries(shape.query ?? {})) {
      url.searchParams.set(name, value)
    }
    const hasBody = endpoint.method !== 'GET'
    return new Request(url, {
      method: endpoint.method,
      headers: {
        host: HOST,
        origin: ORIGIN,
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(shape.body ?? {}) } : {}),
    })
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true })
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

    await fixture.begin()
    await ensureMcpOauthResource({
      db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResource,
      identifier: `${ORIGIN}/api/mcp`,
      allowedScopes: API_KEY_SCOPES,
    })
    const { getAuth } = await import('@/lib/server/auth/index')
    const auth = await getAuth()
    routed = routedEndpoints(auth.api as unknown as Record<string, LibraryEndpoint>)
    handler = (req) => auth.handler(req)
    const context = (await auth.$context) as unknown as { socialProviders: { id: string }[] }
    providerIds = context.socialProviders.map((provider) => provider.id)
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await fixture.rollback()
    await fixture.close()
  })

  // The controls: the instance has the identity provider registered, and the
  // reader found its routes, including one from the core, one from a plugin
  // and one this app closes.
  it('reads the routes of the production instance', () => {
    const keys = routed.map((endpoint) => endpoint.key)

    expect(providerIds).toContain('oidc_acme')
    expect(keys.length).toBeGreaterThan(50)
    expect(keys).toEqual(
      expect.arrayContaining(['POST /sign-in/email', 'GET /magic-link/verify', 'GET /token'])
    )
  })

  it('has a recorded guard for every routed endpoint', () => {
    const missing = routed
      .map((endpoint) => endpoint.key)
      .filter((key) => !(key in AUTH_ENDPOINT_GUARDS))

    expect(named(missing), 'routed endpoints with no entry in _auth-endpoint-guards.ts').toBe(
      'none'
    )
  })

  it('records no endpoint that is not routed', () => {
    const routedKeys = new Set(routed.map((endpoint) => endpoint.key))
    const stale = Object.keys(AUTH_ENDPOINT_GUARDS).filter((key) => !routedKeys.has(key))

    expect(named(stale), 'entries in _auth-endpoint-guards.ts that are not routed').toBe('none')
  })

  it('marks as closed exactly the paths closed to HTTP', () => {
    const closedByConfig = routed
      .filter((endpoint) => HTTP_DISABLED_AUTH_PATHS.includes(endpoint.path))
      .map((endpoint) => endpoint.key)

    expect(
      named(difference(keysGuardedBy('closed'), closedByConfig)),
      'endpoints whose closed mark and the closed list disagree'
    ).toBe('none')
  })

  it('answers 404 over HTTP for every closed endpoint', async () => {
    const answered: string[] = []
    for (const endpoint of routed) {
      if (AUTH_ENDPOINT_GUARDS[endpoint.key] !== 'closed') continue
      const res = await handler(request(endpoint))
      if (res.status !== 404) answered.push(endpoint.key)
    }

    expect(named(answered), 'closed endpoints that answered').toBe('none')
  })

  it('marks as session exactly the open endpoints with a session middleware', () => {
    const withMiddleware = routed
      .filter((endpoint) => endpoint.hasSessionMiddleware)
      .filter((endpoint) => AUTH_ENDPOINT_GUARDS[endpoint.key] !== 'closed')
      .map((endpoint) => endpoint.key)

    expect(
      named(difference(keysGuardedBy('session'), withMiddleware)),
      'endpoints whose session mark and middleware disagree'
    ).toBe('none')
  })

  it('marks as sign-in policy exactly the paths the policy hooks name', () => {
    const namedByHooks = routed
      .filter((endpoint) => isSignInPath(endpoint.path))
      .map((endpoint) => endpoint.key)

    expect(
      named(difference(keysGuardedBy('sign-in-policy'), namedByHooks)),
      'endpoints whose sign-in policy mark and the policy hooks disagree'
    ).toBe('none')
  })

  it('answers 401 with no session for every handler-session endpoint', async () => {
    const open: string[] = []
    for (const endpoint of routed) {
      if (AUTH_ENDPOINT_GUARDS[endpoint.key] !== 'handler-session') continue
      const probe = HANDLER_SESSION_PROBES[endpoint.key]
      const res = probe ? await handler(request(endpoint, probe)) : null
      if (res?.status !== 401) open.push(endpoint.key)
    }

    expect(named(open), 'handler-session endpoints that did not answer 401').toBe('none')
  })
})
