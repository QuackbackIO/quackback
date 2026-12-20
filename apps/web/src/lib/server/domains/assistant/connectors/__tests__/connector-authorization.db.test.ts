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
import { finishConnectorOAuth, startConnectorOAuth } from '../oauth-provider'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'

vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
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

// The two remote services are synthetic. The key, grant, signed state,
// connector, permission checks and token writes use production code.
const remote = vi.hoisted(() => ({ exchange: vi.fn(), discover: vi.fn(async () => []) }))
vi.mock('../mcp-client', () => ({
  openConnectorSession: async () => ({ listTools: remote.discover, close: async () => {} }),
}))
vi.mock('@modelcontextprotocol/sdk/client/auth.js', async (original) => ({
  ...(await original<typeof import('@modelcontextprotocol/sdk/client/auth.js')>()),
  auth: async (provider: OAuthClientProvider) => {
    const state = await provider.state!()
    await provider.saveCodeVerifier('synthetic-code-verifier')
    const url = new URL('https://authorization.example.test/login')
    url.searchParams.set('state', state)
    await provider.redirectToAuthorization(url)
  },
}))
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    provider: OAuthClientProvider
    constructor(_url: URL, options: { authProvider: OAuthClientProvider }) {
      this.provider = options.authProvider
    }
    async finishAuth(code: string) {
      remote.exchange(code)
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
    const start = await startConnectorOAuth(row.id, request, keyInitiator(apiKey), guard)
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
