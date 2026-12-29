import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { apiKeys, eq, principal, user } from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import {
  createApiKey,
  rotateApiKey,
  revokeApiKey,
} from '@/lib/server/domains/api-keys/api-key.service'
import { keyInitiator } from '@/lib/server/domains/api-keys/continued-authority'
import { connectorGuard } from '../connector-access'
import {
  createConnector,
  updateConnector,
  getConnector,
  ConnectorOAuthRequiredError,
} from '../connectors.service'
import { deleteConnector, refreshConnector } from '../connectors.health'
import {
  createConnectorOAuthProvider,
  finishConnectorOAuth,
  startConnectorOAuth,
} from '../oauth-provider'
import { getValidConnectorAccessToken } from '../connector-tokens'
import type { DiscoveredMcpTool } from '../mcp-client'
import type { OAuthClientProvider } from '@modelcontextprotocol/client'

vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    getBaseUrl: () => 'https://workspace.example.test',
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key === 'secretKey'
          ? 'test-secret-key-for-connector-consent-abcdefgh'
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
vi.mock('@/lib/server/domains/teams', () => ({ addPrincipalToDefaultTeam: vi.fn() }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.seats', () => ({
  isPausedTeamSeat: async () => false,
}))
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  checkUrlSafety: vi.fn(async () => ({ safe: true })),
  safePinnedFetch: vi.fn(async () => {
    throw new Error('unexpected network')
  }),
}))

const session = vi.hoisted(() => ({ check: vi.fn(async () => 'ok') }))
vi.mock('@/lib/server/auth/callback-session', () => ({ checkCallbackSession: session.check }))

// The two remote services are synthetic. The key, grant, signed state,
// connector, permission checks and token writes use production code.
const remote = vi.hoisted(() => ({
  authorizationEndpoint: vi.fn(() => 'https://authorization.example.test/login'),
  exchange: vi.fn<(code: string) => Promise<void>>(),
  discover: vi.fn(async (): Promise<DiscoveredMcpTool[]> => []),
}))
vi.mock('../mcp-client', () => ({
  openConnectorSession: async () => ({ listTools: remote.discover, close: async () => {} }),
}))
vi.mock('@modelcontextprotocol/client', async (original) => ({
  ...(await original<typeof import('@modelcontextprotocol/client')>()),
  discoverOAuthServerInfo: async () => ({
    authorizationServerUrl: 'https://authorization.example.test',
    authorizationServerMetadata: {
      issuer: 'https://authorization.example.test',
      authorization_endpoint: 'https://authorization.example.test/login',
      token_endpoint: 'https://authorization.example.test/token',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    },
  }),
  auth: async (provider: OAuthClientProvider) => {
    const state = await provider.state!()
    await provider.saveCodeVerifier('synthetic-code-verifier-' + state)
    const url = new URL(remote.authorizationEndpoint())
    url.searchParams.set('state', state)
    await provider.redirectToAuthorization(url)
  },
  StreamableHTTPClientTransport: class {
    provider: OAuthClientProvider
    constructor(_url: URL, options: { authProvider: OAuthClientProvider }) {
      this.provider = options.authProvider
    }
    async finishAuth(params: URLSearchParams) {
      await remote.exchange(params.get('code')!)
      await this.provider.saveTokens({ access_token: 'synthetic-token', token_type: 'Bearer' })
    }
  },
}))

const fixture = await createDbTestFixture()
const guard = connectorGuard(new Set(ALL_PERMISSIONS))
const agent = connectorGuard(new Set([PERMISSIONS.AI_CUSTOMER_MANAGE]))
const copilot = connectorGuard(new Set([PERMISSIONS.AI_TEAMMATE_MANAGE]))
const assignments = { agent: true, copilot: false }

async function start() {
  const principalId = createId('principal'),
    userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Manager', email: userId + '@example.test' })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  const { apiKey } = await createApiKey(
    { name: 'Connector management', scopes: ['write:access', 'write:settings', 'write:feedback'] },
    principalId
  )
  const row = await createConnector({
    name: 'Books',
    url: 'https://catalog.example.test/mcp',
    authMode: 'oauth',
    assignments,
  }).catch((error) => {
    if (error instanceof ConnectorOAuthRequiredError) return error.row
    throw error
  })
  const request = new Request('https://workspace.example.test/oauth/connector/callback', {
    headers: { host: 'workspace.example.test' },
  })
  const authorize = async () => {
    const start = await startConnectorOAuth(row.id, keyInitiator(apiKey), guard)
    const callback = new URL(request.url)
    callback.searchParams.set('state', new URL(start.authorizationUrl).searchParams.get('state')!)
    callback.searchParams.set('code', 'synthetic-code')
    return () => finishConnectorOAuth(new Request(callback, { headers: request.headers }))
  }
  return { row, apiKey, principalId, authorize }
}

describe.skipIf(!fixture.available)(
  'connector authority survives an OAuth round trip only while valid',
  () => {
    beforeEach(async () => {
      vi.clearAllMocks()
      await fixture.begin()
    })
    afterEach(() => fixture.rollback())
    afterAll(() => fixture.close())

    it('binds consent to one attempt and redeems the same callback only once', async () => {
      const { authorize, row } = await start()
      const finish = await authorize()
      expect((await finish()).headers.get('location')).toContain('oauth=connected')
      expect((await finish()).headers.get('location')).toContain('oauth=error')
      expect(remote.exchange).toHaveBeenCalledTimes(1)
      expect(remote.discover).toHaveBeenCalledTimes(1)
      const after = await getConnector(row.id)
      expect(after?.secrets).toBeTruthy()
      expect(after?.secrets).not.toContain('synthetic-token')
    })

    it.each(['none', 'oauth'] as const)(
      'refuses a bearer field when creating a connector in %s mode',
      async (authMode) => {
        await expect(
          createConnector({
            name: 'Books',
            url: 'https://catalog.example.test/mcp',
            authMode,
            assignments,
            bearerToken: 'synthetic-test-value',
          })
        ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
        expect(remote.discover).not.toHaveBeenCalled()
      }
    )
    it.each(['https://catalog.example.test/mcp#books', 'https://reader@catalog.example.test/mcp'])(
      'requires a connector endpoint without a fragment or user info (%s)',
      async (url) => {
        await expect(
          createConnector({ name: 'Books', url, authMode: 'none', assignments })
        ).rejects.toMatchObject({ code: 'CONNECTOR_URL_INVALID' })
        expect(remote.discover).not.toHaveBeenCalled()
      }
    )
    it.each(['auth_required', 'session_mismatch'])(
      'does not store an account approved in another browser (%s)',
      async (result) => {
        const { authorize, principalId } = await start()
        const finish = await authorize()
        session.check.mockResolvedValueOnce(result)
        expect((await finish()).headers.get('location')).toContain(`reason=${result}`)
        expect(session.check).toHaveBeenCalledWith(expect.any(Headers), principalId)
        expect(remote.exchange).not.toHaveBeenCalled()
        // Signing in as that teammate and returning still works.
        expect((await finish()).headers.get('location')).toContain('oauth=connected')
      }
    )
    it('does not send the user to an HTTP consent page', async () => {
      const { authorize } = await start()
      remote.authorizationEndpoint.mockReturnValueOnce('http://authorization.example.test/login')
      await expect(authorize()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(remote.exchange).not.toHaveBeenCalled()
    })
    it('keeps a newer provider save when the URL, mode and assistants are unchanged', async () => {
      const { row, principalId } = await start()
      const flow = { stage: 'finish', attempt: 'a'.repeat(48), initiator: { principalId } } as const
      const started = createConnectorOAuthProvider(row, { ...flow, stage: 'start' })
      await started.saveCodeVerifier('synthetic-code-verifier')
      const prior = await getConnector(row.id)
      const current = await getConnector(row.id)
      const early = createConnectorOAuthProvider(prior!, flow)
      const late = createConnectorOAuthProvider(current!, flow)
      await early.saveTokens!({ access_token: 'current-synthetic-value', token_type: 'Bearer' })
      await expect(
        late.saveTokens!({ access_token: 'outdated-synthetic-value', token_type: 'Bearer' })
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const stored = await getConnector(row.id)
      expect(stored?.secrets === prior?.secrets).toBe(true)
      await expect(getValidConnectorAccessToken(stored!)).resolves.toBe('current-synthetic-value')
      await expect(
        getValidConnectorAccessToken({ ...stored!, authMode: 'none' })
      ).resolves.toBeNull()
      await expect(
        getValidConnectorAccessToken({ ...stored!, authMode: 'bearer' })
      ).resolves.toBeNull()
    })
    it('keeps provider errors out of the return URL', async () => {
      const { row, authorize } = await start()
      const finish = await authorize()
      remote.exchange.mockRejectedValueOnce(new Error('private synthetic provider details'))
      const result = await finish()
      expect(result.status).toBe(302)
      const location = new URL(result.headers.get('location')!)
      expect(location.pathname).toBe('/admin/settings/ai/actions/' + row.id)
      expect(location.search).toBe('?oauth=error&reason=exchange_failed')
      expect(remote.discover).not.toHaveBeenCalled()
    })
    it('expires an unfinished approval after ten minutes', async () => {
      const { authorize } = await start()
      const finish = await authorize()
      const afterExpiry = Date.now() + 601_000
      const clock = vi.spyOn(Date, 'now').mockReturnValue(afterExpiry)
      try {
        expect((await finish()).headers.get('location')).toContain('oauth=error')
        expect(remote.exchange).not.toHaveBeenCalled()
        expect(remote.discover).not.toHaveBeenCalled()
      } finally {
        clock.mockRestore()
      }
    })

    it.each(['revoked', 'disconnected'])(
      'does not overwrite the current connector when %s while waiting for the provider',
      async (change) => {
        const { row, authorize, apiKey } = await start()
        const finish = await authorize()
        const pending = await getConnector(row.id)
        expect(pending?.secrets).toBeTruthy()
        remote.exchange.mockImplementationOnce(async () => {
          if (change === 'revoked') await revokeApiKey(apiKey.id)
          else await updateConnector(row.id, { authMode: 'none' }, guard)
        })
        expect((await finish()).headers.get('location')).toContain('oauth=error')
        expect(remote.exchange).toHaveBeenCalledTimes(1)
        expect(remote.discover).not.toHaveBeenCalled()
        const saved = await getConnector(row.id)
        expect(saved?.authMode).toBe(change === 'revoked' ? 'oauth' : 'none')
        expect(saved?.secrets === (change === 'revoked' ? pending?.secrets : null)).toBe(true)
      }
    )

    it('validates the authentication mode and discards stale tools before the next refresh', async () => {
      const { row, authorize } = await start()
      const finish = await authorize()
      remote.discover.mockResolvedValueOnce([
        { name: 'lookup', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
      ])
      expect((await finish()).headers.get('location')).toContain('oauth=connected')
      const connected = await getConnector(row.id)
      expect(connected?.tools.map((t) => t.name)).toEqual(['lookup'])
      expect(connected?.lastSyncedAt).toBeInstanceOf(Date)
      await expect(
        updateConnector(row.id, { bearerToken: 'synthetic-test-token' }, agent)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        updateConnector(row.id, { clearBearerToken: true }, agent)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(updateConnector(row.id, { authMode: 'bearer' }, agent)).rejects.toMatchObject({
        code: 'CONNECTOR_BEARER_REQUIRED',
      })
      expect((await getConnector(row.id))?.tools).toEqual(connected?.tools)
      const changed = await updateConnector(
        row.id,
        { authMode: 'bearer', bearerToken: 'synthetic-test-token' },
        agent
      )
      expect(changed).toMatchObject({
        authMode: 'bearer',
        tools: [],
        lastSyncedAt: null,
        status: 'error',
        lastError: 'Refresh required',
      })
      expect(changed?.secrets).toBeTruthy()
      await expect(getValidConnectorAccessToken(changed!)).resolves.toBe('synthetic-test-token')
      await expect(
        getValidConnectorAccessToken({ ...changed!, authMode: 'none' })
      ).resolves.toBeNull()
      await expect(
        getValidConnectorAccessToken({ ...changed!, authMode: 'oauth' })
      ).resolves.toBeNull()
      const cleared = await updateConnector(row.id, { clearBearerToken: true }, agent)
      expect(cleared?.secrets).toBeNull()
      expect(remote.discover).toHaveBeenCalledTimes(1)
    })

    it.each([
      'revoked',
      'rotated',
      'expired',
      'lost authority',
      'reassigned',
      'another attempt',
      'changed authentication',
    ])('rejects %s before exchanging a code', async (change) => {
      const { authorize, row, apiKey, principalId } = await start()
      const finish = await authorize()
      if (change === 'revoked') await revokeApiKey(apiKey.id)
      if (change === 'rotated') await rotateApiKey(apiKey.id)
      if (change === 'expired')
        await testDb
          .update(apiKeys)
          .set({ expiresAt: new Date(0) })
          .where(eq(apiKeys.id, apiKey.id))
      if (change === 'lost authority')
        await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, principalId))
      if (change === 'reassigned')
        await updateConnector(row.id, { assignments: { agent: false, copilot: true } }, guard)
      if (change === 'another attempt') await authorize()
      if (change === 'changed authentication')
        await updateConnector(row.id, { authMode: 'none' }, guard)
      expect((await finish()).headers.get('location')).toContain('oauth=error')
      expect(remote.exchange).not.toHaveBeenCalled()
      expect(remote.discover).not.toHaveBeenCalled()
    })

    it('checks the current assignments on changes, refresh and deletion. A different endpoint needs its own registration', async () => {
      const { row } = await start()
      await expect(
        updateConnector(row.id, { url: 'https://new.example.test/mcp' }, guard)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        updateConnector(row.id, { assignments: { agent: false, copilot: true } }, copilot)
      ).rejects.toMatchObject({ code: 'FORBIDDEN' })
      await expect(
        updateConnector(row.id, { assignments: { ...assignments, workspace: true } }, agent)
      ).rejects.toMatchObject({ code: 'FORBIDDEN' })
      await expect(deleteConnector(row.id, copilot)).rejects.toMatchObject({ code: 'FORBIDDEN' })
      await expect(refreshConnector(row.id, copilot)).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect(remote.discover).not.toHaveBeenCalled()
      expect(await deleteConnector(row.id, agent)).toBe(true)
    })
  }
)
