import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { connectors, eq, principal, user } from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { connectorGuard } from '../connector-access'
import {
  ConnectorOAuthRequiredError,
  createConnector,
  getConnector,
  type ConnectorRow,
} from '../connectors.service'
import { refreshConnector } from '../connectors.health'
import {
  connectorClientMetadataDocument,
  finishConnectorOAuth,
  startConnectorOAuth,
} from '../oauth-provider'
import { readSecrets, writeSecrets } from '../connector-secrets'
import { ConnectorReconnectRequiredError } from '../connector-tokens'
import { openRowSession } from '../connector-session'
import { AUTH, createFakeMcpServer, SERVER } from './fake-mcp-server'

const remote = vi.hoisted(() => ({
  fetch: (() => {
    throw new Error('no server')
  }) as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  baseUrl: 'https://workspace.example.test',
  /** Whether the workspace's address is one the internet can reach. */
  isPublic: true,
}))
vi.mock('@/lib/server/secret-key', async (original) => ({
  ...(await original<typeof import('@/lib/server/secret-key')>()),
  activeSecretKey: () => 'test-secret-key-for-connector-tokens-abcdefgh',
}))
vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    getBaseUrl: () => remote.baseUrl,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key === 'secretKey'
          ? 'test-secret-key-for-connector-tokens-abcdefgh'
          : Reflect.get(target, key),
    }),
  }
})
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => 'principal:user:' + id },
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.seats', () => ({
  isPausedTeamSeat: async () => false,
}))
vi.mock('@/lib/server/auth/callback-session', () => ({ checkCallbackSession: async () => 'ok' }))
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  checkUrlSafety: async (url: string) => ({
    safe: !url.startsWith(remote.baseUrl) || remote.isPublic,
  }),
  safePinnedFetch: (input: RequestInfo | URL, init?: RequestInit) => remote.fetch(input, init),
}))

const fixture = await createDbTestFixture()
const guard = connectorGuard(new Set(ALL_PERMISSIONS))
let server: ReturnType<typeof createFakeMcpServer>
let initiator: { principalId: ReturnType<typeof createId<'principal'>> }

async function pending(): Promise<ConnectorRow> {
  return createConnector({
    name: 'Catalog',
    url: SERVER,
    authMode: 'oauth',
    assignments: { agent: true, copilot: false },
  }).catch((error) => {
    if (error instanceof ConnectorOAuthRequiredError) return error.row
    throw error
  })
}

/** Start a sign-in and approve it, returning the authorization URL and result. */
async function signIn(row: ConnectorRow) {
  const callback = `${remote.baseUrl}/oauth/connector/callback`
  const headers = { host: new URL(remote.baseUrl).host, 'x-forwarded-proto': 'https' }
  const { authorizationUrl } = await startConnectorOAuth(row.id, initiator, guard)
  const authorization = new URL(authorizationUrl)
  const back = new URL(callback)
  back.searchParams.set('state', authorization.searchParams.get('state')!)
  /** Return with the given answer, by default an approval from the right server. */
  const finish = (answer: Record<string, string> = { code: 'code', iss: AUTH }) => {
    for (const [name, value] of Object.entries(answer)) back.searchParams.set(name, value)
    return finishConnectorOAuth(new Request(back, { headers }))
  }
  return { authorization, finish }
}

async function connected(): Promise<ConnectorRow> {
  const row = await pending()
  const { finish } = await signIn(row)
  expect((await finish()).headers.get('location')).toContain('oauth=connected')
  return (await getConnector(row.id))!
}

async function lookup(row: ConnectorRow) {
  const session = await openRowSession(row)
  try {
    return await session.callTool('lookup', {})
  } finally {
    await session.close()
  }
}

/** Bring the stored access token close to its expiry. */
async function expiring(row: ConnectorRow) {
  const { oauth } = readSecrets(row)
  const soon = new Date(Date.now() + 30_000).toISOString()
  await writeSecrets(row, { oauth: { ...oauth, expiresAt: soon, refreshAt: undefined } })
}

const refreshes = () =>
  server.tokenRequests.filter((body) => body.get('grant_type') === 'refresh_token')

describe.skipIf(!fixture.available)('connector tokens over their lifetime', () => {
  beforeEach(async () => {
    await fixture.begin()
    server = createFakeMcpServer()
    remote.fetch = server.fetch
    remote.baseUrl = 'https://workspace.example.test'
    remote.isPublic = true
    const principalId = createId('principal')
    const userId = createId('user')
    await testDb
      .insert(user)
      .values({ id: userId, name: 'Manager', email: userId + '@example.test' })
    await testDb
      .insert(principal)
      .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
    initiator = { principalId }
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await fixture.rollback()
  })
  afterAll(() => fixture.close())

  it('signs in, lists tools and calls one', async () => {
    const row = await connected()
    expect(row).toMatchObject({ status: 'connected', lastError: null })
    expect(row.tools.map((tool) => tool.name)).toEqual(['lookup'])
    expect(await lookup(row)).toMatchObject({ ok: true })
    expect(refreshes()).toHaveLength(0)
  })

  it('refreshes and completes the same call when the server rejects the token', async () => {
    const row = await connected()
    server.expireAccess()
    expect(await lookup(row)).toMatchObject({ ok: true })
    expect(refreshes()).toHaveLength(1)
    expect(refreshes()[0].get('resource')).toBe(SERVER)
    // The rotated refresh token is saved, so the next expiry works too.
    server.expireAccess()
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
    expect(refreshes()).toHaveLength(2)
  })

  it('refreshes ahead of a known expiry without a rejected request', async () => {
    const row = await connected()
    await expiring(row)
    server.requests.length = 0
    server.tokenRequests.length = 0
    expect(await lookup(row)).toMatchObject({ ok: true })
    expect(server.requests[0]).toBe('POST /token')
    expect(refreshes()).toHaveLength(1)
  })

  it('spends a refresh token once when calls expire together', async () => {
    const row = await connected()
    server.expireAccess()
    const readers = await Promise.all([1, 2, 3].map(async () => (await getConnector(row.id))!))
    const results = await Promise.all(readers.map(lookup))
    expect(results.map((result) => result.ok)).toEqual([true, true, true])
    expect(refreshes()).toHaveLength(1)
  })

  it('refreshes the tool list with an expired token without reporting a conflict', async () => {
    const row = await connected()
    server.expireAccess()
    expect(await refreshConnector(row.id, guard)).toMatchObject({ status: 'connected' })
  })

  it('asks to reconnect once the grant is revoked, and stops presenting its token', async () => {
    const row = await connected()
    server.revokeGrant()
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
    await expect(lookup((await getConnector(row.id))!)).rejects.toBeInstanceOf(
      ConnectorReconnectRequiredError
    )
    expect(refreshes()).toHaveLength(1)
    expect(await refreshConnector(row.id, guard)).toMatchObject({
      status: 'error',
      lastError: 'Authorization expired',
    })
  })

  it('asks to reconnect when a refresh is refused without an OAuth error', async () => {
    const row = await connected()
    server.expireAccess()
    server.plainRefusal = true
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
    await expect(lookup((await getConnector(row.id))!)).rejects.toBeInstanceOf(
      ConnectorReconnectRequiredError
    )
    expect(refreshes()).toHaveLength(1)
  })

  it.each(['temporarily_unavailable', 'server_error'])(
    'keeps the grant when a refresh is put off with %s',
    async (error) => {
      const row = await connected()
      server.expireAccess()
      server.refusal = error
      await expect(lookup(row)).rejects.not.toBeInstanceOf(ConnectorReconnectRequiredError)
      server.refusal = ''
      expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
    }
  )

  it('recognises a refusal sent with a 200', async () => {
    const row = await connected()
    server.expireAccess()
    server.refusal = 'invalid_grant'
    server.refusalStatus = 200
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
  })

  it.each(['invalid_client', 'unauthorized_client'])(
    'registers again after its client is refused with %s',
    async (error) => {
      const row = await connected()
      server.expireAccess()
      server.refusal = error
      await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
      const { authorization } = await signIn((await getConnector(row.id))!)
      expect(authorization.searchParams.get('client_id')).toBe('client-2')
    }
  )

  it('sends the current token when replacing it early takes too long', async () => {
    const row = await connected()
    await expiring(row)
    server.duringTokenRequest = () => new Promise((resolve) => setTimeout(resolve, 5000))
    expect(await lookup(row)).toMatchObject({ ok: true })
  })

  it.each([0, 40])('reuses a token whose lifetime is given as %i seconds', async (seconds) => {
    server.expiresIn = seconds
    await lookup(await connected())
    expect(refreshes()).toHaveLength(0)
  })

  it('asks to reconnect when the server wants a scope the grant lacks', async () => {
    const row = await connected()
    server.missingScope = 'items:write'
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
  })

  it('does not carry out a call whose token arrived after the caller gave up', async () => {
    const session = await openRowSession(await connected())
    server.expireAccess()
    server.methods.length = 0
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now')
    server.duringTokenRequest = async () => void clock.mockReturnValue(start + 11_000)
    try {
      expect(await session.callTool('lookup', {})).toMatchObject({ ok: false })
    } finally {
      clock.mockRestore()
    }
    expect(server.methods).not.toContain('tools/call')
  })

  it('counts every wait for a token against the same call', async () => {
    const row = await connected()
    const session = await openRowSession(row)
    await expiring(row)
    server.methods.length = 0
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    server.beforeRefreshArrives = async () => {
      now += 6_000
      server.expireAccess()
      server.duringTokenRequest = async () => void (now += 5_000)
    }
    try {
      expect(await session.callTool('lookup', {})).toMatchObject({ ok: false })
    } finally {
      clock.mockRestore()
    }
    expect(refreshes()).toHaveLength(2)
    expect(server.methods).not.toContain('tools/call')
  })

  it('refreshes once when calls that share a session are rejected one after the other', async () => {
    const session = await openRowSession(await connected())
    server.expireAccess()
    server.slowRejections = [0, 150]
    const calls = await Promise.all([
      session.callTool('lookup', {}),
      session.callTool('lookup', {}),
    ])
    expect(calls.map((call) => call.ok)).toEqual([true, true])
    expect(refreshes()).toHaveLength(1)
  })

  it('keeps the grant through an authorization server outage', async () => {
    const row = await connected()
    server.expireAccess()
    server.tokenOutage = true
    await expect(lookup(row)).rejects.not.toBeInstanceOf(ConnectorReconnectRequiredError)
    server.tokenOutage = false
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
  })

  it('finds the token endpoint for credentials stored without discovery details', async () => {
    const row = await connected()
    const { oauth } = readSecrets(row)
    await writeSecrets(row, {
      oauth: {
        accessToken: oauth!.accessToken,
        refreshToken: oauth!.refreshToken,
        clientId: oauth!.client!.client_id,
      },
    })
    server.expireAccess()
    // Failing to look is not the same as finding none, which would send the
    // refresh token to the MCP server itself.
    const failures = [
      () => new Response('unavailable', { status: 503 }),
      () => new Response('<h1>Back soon</h1>', { headers: { 'content-type': 'text/html' } }),
      () => new Response(new ReadableStream({ pull: (body) => body.error(new Error('reset')) })),
    ]
    for (const failure of failures) {
      server.metadataAnswer = failure
      await expect(lookup(row)).rejects.not.toBeInstanceOf(ConnectorReconnectRequiredError)
    }
    server.metadataAnswer = undefined
    server.authMetadataOutage = true
    await expect(lookup(row)).rejects.not.toBeInstanceOf(ConnectorReconnectRequiredError)
    server.authMetadataOutage = false
    expect(server.requests.filter((request) => request.endsWith('/token'))).toHaveLength(1)
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
  })

  it('asks for a new sign-in on reconnect while the old one still works', async () => {
    const row = await connected()
    const before = row.secrets
    const { authorization, finish } = await signIn(row)
    expect(authorization.pathname).toBe('/authorize')
    expect(refreshes()).toHaveLength(0)
    // Until it is approved, the current sign-in keeps answering, and may refresh.
    server.expireAccess()
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
    expect((await getConnector(row.id))!.secrets).not.toBe(before)
    expect(server.registrations.size).toBe(1)
  })

  it('keeps the connection in use when a new sign-in is never finished', async () => {
    const row = await connected()
    remote.baseUrl = 'https://moved.example.test'
    await signIn(row)
    expect(server.registrations.size).toBe(2)
    server.expireAccess()
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
  })

  it('keeps refreshed tokens when a sign-in starts during the refresh', async () => {
    const row = await connected()
    server.expireAccess()
    let started: Awaited<ReturnType<typeof signIn>>
    server.duringTokenRequest = async () => (started = await signIn((await getConnector(row.id))!))
    expect(await lookup(row)).toMatchObject({ ok: true })
    server.expireAccess()
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
    expect((await started!.finish()).headers.get('location')).toContain('oauth=connected')
  })

  it('finishes a sign-in while the tokens in use are refreshed', async () => {
    const row = await connected()
    const { finish } = await signIn(row)
    server.duringTokenRequest = async () => {
      server.expireAccess()
      await lookup((await getConnector(row.id))!)
    }
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
  })

  it('never puts old tokens back over a sign-in that finished during the refresh', async () => {
    const row = await connected()
    const { finish } = await signIn(row)
    server.expireAccess()
    // Two calls in one turn share the row. The second waits for the first.
    server.beforeRefreshArrives = async () => {
      await finish()
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    await Promise.all([lookup(row), lookup(row)])
    const saved = readSecrets((await getConnector(row.id))!).oauth
    expect(saved?.accessToken).toBe('access-3')
  })

  it('does not carry a refresh token over from the sign-in it replaces', async () => {
    const row = await connected()
    server.issueRefreshTokens = false
    const { finish } = await signIn(row)
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
    expect(readSecrets((await getConnector(row.id))!).oauth?.refreshToken).toBeUndefined()
  })

  it('registers again when the workspace address changed', async () => {
    const row = await connected()
    remote.baseUrl = 'https://moved.example.test'
    const { authorization, finish } = await signIn(row)
    expect(authorization.searchParams.get('client_id')).toBe('client-2')
    expect(server.registrations.get('client-2')).toEqual([
      'https://moved.example.test/oauth/connector/callback',
    ])
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
  })

  it('uses the metadata address and scopes the server names in its challenge', async () => {
    server.metadataPath = '/meta/resource'
    server.challengeScope = 'items:read items:write'
    const row = await pending()
    const { authorization, finish } = await signIn(row)
    expect(authorization.origin).toBe('https://auth.example.test')
    expect(authorization.searchParams.get('scope')).toBe('items:read items:write')
    server.requests.length = 0
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
    // The code goes where sign-in happened, without looking the server up again.
    expect(server.requests[0]).toBe('POST /token')
  })

  it('falls back to the well-known address when the named one does not answer', async () => {
    server.challengeIsUnreachable = true
    const { finish } = await signIn(await pending())
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
  })

  it('asks to stay signed in when the challenge leaves that out', async () => {
    server.challengeScope = 'items:read'
    server.scopes = ['items:read', 'offline_access']
    const { authorization } = await signIn(await pending())
    expect(authorization.searchParams.get('scope')).toBe('items:read offline_access')
  })

  it.each([
    ['another server', { code: 'code', iss: 'https://other.example.test' }],
    ['a server that leaves its name out', { code: 'code' }],
    ['another server declining', { error: 'access_denied', iss: 'https://other.example.test' }],
  ])('refuses an answer from %s without spending its code', async (_case, answer) => {
    const row = await pending()
    const { finish } = await signIn(row)
    expect((await finish(answer as Record<string, string>)).headers.get('location')).toContain(
      'reason=exchange_failed'
    )
    expect(server.tokenRequests).toHaveLength(0)
  })

  it('signs in with its metadata document where a server takes no registrations', async () => {
    server.allowRegistration = false
    server.acceptsMetadataDocuments = true
    const row = await pending()
    const { authorization, finish } = await signIn(row)
    const document = connectorClientMetadataDocument()
    expect(document.client_id).toBe(
      'https://workspace.example.test/oauth/connector/client-metadata.json'
    )
    expect(authorization.searchParams.get('client_id')).toBe(document.client_id)
    expect(document.redirect_uris).toEqual([authorization.searchParams.get('redirect_uri')])
    expect((await finish()).headers.get('location')).toContain('oauth=connected')
    server.expireAccess()
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
    // Signing in again reuses it.
    expect((await signIn(row)).authorization.searchParams.get('client_id')).toBe(document.client_id)
  })

  it('uses its metadata document before registering where a server takes both', async () => {
    server.acceptsMetadataDocuments = true
    const { authorization } = await signIn(await pending())
    expect(authorization.searchParams.get('client_id')).toBe(
      'https://workspace.example.test/oauth/connector/client-metadata.json'
    )
    expect(server.registrations.size).toBe(0)
  })

  it('stops using its metadata document when its address becomes private', async () => {
    server.acceptsMetadataDocuments = true
    const row = await connected()
    remote.isPublic = false
    expect((await signIn(row)).authorization.searchParams.get('client_id')).toBe('client-1')
  })

  it.each([
    ['its address is private', () => void (remote.isPublic = false)],
    [
      'callbacks return through a gateway on another origin',
      () => void vi.stubEnv('INTEGRATION_OAUTH_GATEWAY_URL', 'https://gateway.example.test'),
    ],
  ])('registers instead when %s', async (_case, arrange) => {
    server.acceptsMetadataDocuments = true
    arrange()
    const { authorization } = await signIn(await pending())
    expect(authorization.searchParams.get('client_id')).toBe('client-1')
  })

  it('asks for the scopes a refused call needed at every later sign-in', async () => {
    server.challengeScope = 'items:read'
    const row = await connected()
    server.missingScope = 'items:write'
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
    const again = await signIn((await getConnector(row.id))!)
    expect(again.authorization.searchParams.get('scope')).toBe('items:read items:write')
    server.missingScope = ''
    expect((await again.finish()).headers.get('location')).toContain('oauth=connected')
    const later = await signIn((await getConnector(row.id))!)
    expect(later.authorization.searchParams.get('scope')).toBe('items:read items:write')
    // Until the server says it does not have that scope.
    await later.finish({ error: 'invalid_scope', iss: AUTH })
    const last = await signIn((await getConnector(row.id))!)
    expect(last.authorization.searchParams.get('scope')).toBe('items:read')
  })

  it('still asks for the refused scope after the tokens are refreshed', async () => {
    server.challengeScope = 'items:read'
    const row = await connected()
    server.missingScope = 'items:write'
    await expect(lookup(row)).rejects.toBeInstanceOf(ConnectorReconnectRequiredError)
    server.missingScope = ''
    server.expireAccess()
    await lookup((await getConnector(row.id))!)
    const { authorization } = await signIn((await getConnector(row.id))!)
    expect(authorization.searchParams.get('scope')).toBe('items:read items:write')
  })

  it('keeps every listed scope when it is not known which ones are held', async () => {
    const row = await connected()
    const { oauth } = readSecrets(row)
    await writeSecrets(row, { oauth: { ...oauth, scope: undefined, stepUpScope: 'items:write' } })
    const { authorization } = await signIn(row)
    expect(authorization.searchParams.get('scope')).toBe('everything items:write')
  })

  it('registers after a sign-in with its metadata document that never came back', async () => {
    server.acceptsMetadataDocuments = true
    const row = await pending()
    const first = await signIn(row)
    expect(first.authorization.searchParams.get('client_id')).toContain('client-metadata.json')
    const second = await signIn((await getConnector(row.id))!)
    expect(second.authorization.searchParams.get('client_id')).toBe('client-1')
  })

  it('registers when a server stops accepting its metadata document', async () => {
    server.acceptsMetadataDocuments = true
    const row = await connected()
    server.acceptsMetadataDocuments = false
    const { authorization } = await signIn(row)
    expect(authorization.searchParams.get('client_id')).toBe('client-1')
  })

  it('uses the older handshake when a server never answers the question', async () => {
    server.ignoresUnknownMethods = true
    expect(await lookup(await connected())).toMatchObject({ ok: true })
  }, 60_000)

  it('sends the older handshake once to a server that never completes it', async () => {
    const row = await connected()
    server.ignoresMethod = 'initialize'
    server.methods.length = 0
    await expect(lookup(row)).rejects.toThrow()
    expect(server.methods.filter((method) => method === 'initialize')).toHaveLength(1)
  }, 60_000)

  it('tells the server when it gives up on a call', async () => {
    const session = await openRowSession(await connected())
    server.ignoresMethod = 'tools/call'
    expect(await session.callTool('lookup', {})).toMatchObject({ ok: false })
    await vi.waitFor(() => expect(server.methods).toContain('notifications/cancelled'))
  }, 60_000)

  it('uses the older handshake when the question makes a server fail', async () => {
    server.failsOnUnknownMethods = true
    expect(await lookup(await connected())).toMatchObject({ ok: true })
  })

  it('keeps the tools of a server that does not declare them', async () => {
    server.capabilities = {}
    expect((await connected()).tools.map((tool) => tool.name)).toEqual(['lookup'])
  })

  it('does not wait long for a server to end the session', async () => {
    server.sessionId = 'session-1'
    const session = await openRowSession(await connected())
    server.neverEndsSessions = true
    const start = Date.now()
    await session.close()
    expect(Date.now() - start).toBeLessThan(5000)
  })

  it('ends the session a server opened', async () => {
    server.sessionId = 'session-1'
    const row = await connected()
    server.requests.length = 0
    await lookup(row)
    expect(server.requests.at(-1)).toBe('DELETE /mcp')
  })

  it.each([
    [true, ['server/discover', 'tools/call']],
    [false, ['server/discover', 'initialize', 'notifications/initialized', 'tools/call']],
  ])('speaks the newest protocol the server knows (modern: %s)', async (modern, methods) => {
    server.modern = modern
    const row = await connected()
    server.methods.length = 0
    expect(await lookup(row)).toMatchObject({ ok: true })
    expect(server.methods).toEqual(methods)
  })

  it('says when a server does not let apps register', async () => {
    server.allowRegistration = false
    const row = await pending()
    await expect(signIn(row)).rejects.toMatchObject({ code: 'CONNECTOR_REGISTRATION_UNSUPPORTED' })
  })

  it('refuses a server that does not say it checks PKCE', async () => {
    server.advertisesPkce = false
    await expect(signIn(await pending())).rejects.toMatchObject({
      code: 'CONNECTOR_DISCOVER_FAILED',
    })
  })

  it('gives one plain error when the server cannot be reached', async () => {
    const row = await pending()
    remote.fetch = async () => {
      throw new TypeError('connect ECONNREFUSED 192.0.2.1:443')
    }
    await expect(signIn(row)).rejects.toMatchObject({ code: 'CONNECTOR_DISCOVER_FAILED' })
  })

  it('returns a declined sign-in to its connector and keeps the current one', async () => {
    const row = await connected()
    const { finish } = await signIn(row)
    const response = await finish({ error: 'access_denied', iss: AUTH })
    expect(response.headers.get('location')).toBe(
      `${remote.baseUrl}/admin/settings/ai/actions/${row.id}?oauth=error&reason=oauth_denied`
    )
    expect(await lookup((await getConnector(row.id))!)).toMatchObject({ ok: true })
  })

  it('leaves a bearer connector to its own token', async () => {
    const row = await connected()
    await testDb.update(connectors).set({ authMode: 'none' }).where(eq(connectors.id, row.id))
    server.expireAccess()
    await expect(lookup((await getConnector(row.id))!)).rejects.toThrow()
    expect(refreshes()).toHaveLength(0)
  })
})
