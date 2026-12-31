import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  apiKeys,
  eq,
  principal,
  user,
  integrations,
  integrationEventMappings,
} from '@/lib/server/db'
import { createApiKey, revokeApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import type { ApiAuthContext } from '@/lib/server/domains/api/auth'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { installationRevision } from '../sync/identity'
import {
  authorizeProvider,
  getInstallation,
  listIntegrations,
  setChannel,
  setDestination,
  updateInstallation,
} from '@/lib/server/domains/api/integrations'
import { connectProvider } from '@/lib/server/domains/api/provider-access'
import { directConnection } from '@/lib/server/domains/api/provider-access-contract'
import { decryptSecrets } from '../encryption'

vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key === 'isPooledTenancy'
          ? false
          : key === 'secretKey'
            ? 'test-secret-key-for-integration-consent-abcdefgh'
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
const calls = vi.hoisted(() => ({
  guarded: vi.fn(),
  fetch: vi.fn(),
  azure: vi.fn(),
  audit: vi.fn(),
  ensure: vi.fn(),
  select: vi.fn(),
}))
vi.mock('@/lib/server/integrations', async (original) => ({
  ...(await original<typeof import('@/lib/server/integrations')>()),
  getIntegrationCatalog: async () => [{ id: 'slack', available: true }],
}))
vi.mock('@/lib/server/integrations/destinations', async (original) => ({
  ...(await original<typeof import('@/lib/server/integrations/destinations')>()),
  ensureDestination: calls.ensure,
  selectDestination: calls.select,
}))
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: calls.guarded,
}))
vi.mock('@/integrations/azure-devops/server/api', async (original) => ({
  ...(await original<typeof import('@/integrations/azure-devops/server/api')>()),
  listProjects: calls.azure,
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/tier-enforce')>()),
  assertTierFeature: vi.fn(),
}))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordChangeByPrincipal: calls.audit }))
const fixture = await createDbTestFixture()

async function manager(chat = false): Promise<ApiAuthContext> {
  const id = createId('principal'),
    userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Manager', email: userId + '@example.test' })
  await testDb
    .insert(principal)
    .values({ id, userId, role: 'admin', type: 'user', createdAt: new Date() })
  const { apiKey } = await createApiKey(
    {
      name: 'Connect',
      scopes: [
        'write:access',
        'write:settings',
        'write:feedback',
        ...(chat ? (['write:chat'] as const) : []),
      ],
    },
    id
  )
  return {
    apiKey,
    principalId: apiKey.principalId,
    role: 'admin',
    permissions: new Set(ALL_PERMISSIONS),
    principal: null,
    scopePrincipalId: id,
    importMode: false,
  }
}
const secret = 'synthetic-credential-123456789'
const samples = [
  { provider: 'freshdesk', subdomain: 'acme', apiKey: secret },
  { provider: 'azure_devops', organizationUrl: 'https://dev.azure.com/acme', pat: secret },
  { provider: 'stripe', apiKey: 'rk_test_' + secret },
  { provider: 'shortcut', apiToken: secret },
  { provider: 'ntfy', url: 'https://ntfy.sh/synthetic', token: secret, sendTest: true },
  { provider: 'segment', incomingSecret: secret },
  { provider: 'make', webhookUrl: 'https://hook.us1.make.com/' + secret, sendTest: true },
  {
    provider: 'zapier',
    webhookUrl: 'https://hooks.zapier.com/hooks/catch/' + secret,
    sendTest: true,
  },
  { provider: 'n8n', webhookUrl: 'https://automation.example.test/hook/' + secret, sendTest: true },
]

async function saved(provider: string, kind: 'events' | 'status' | 'webhook') {
  const [row] = await testDb
    .insert(integrations)
    .values({
      integrationType: provider,
      status: 'active',
      config: kind === 'status' ? { statusSyncEnabled: true } : {},
    })
    .returning()
  const boardId = createId('board')
  if (kind !== 'status') {
    await testDb.insert(integrationEventMappings).values({
      integrationId: row!.id,
      eventType: 'message.created',
      actionType: 'send_message',
      enabled: true,
      targetKey: kind === 'webhook' ? 'https://example.test/' + secret : 'C1',
      filters: { boardIds: [boardId, createId('user')] },
    })
  }
  return { id: row!.id, revision: installationRevision(row!), boardId }
}

describe.skipIf(!fixture.available)('verified integration credentials', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.resetAllMocks()
    vi.stubGlobal('fetch', calls.fetch)
    calls.fetch.mockImplementation(async () =>
      Response.json({ name: 'Synthetic', workspace2: { name: 'Demo', url_slug: 'demo' } })
    )
    calls.guarded.mockImplementation(async () => Response.json({ ok: true }))
    calls.azure.mockResolvedValue([])
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    await fixture.rollback()
  })
  afterAll(() => fixture.close())

  it.each(samples)(
    'verifies and saves $provider using real persistence and simulated provider transport',
    async (sample) => {
      const auth = await manager()
      const input = directConnection.parse(sample)
      const result = await connectProvider(auth, input)
      expect(result).toMatchObject({ connected: true, provider: sample.provider })
      expect(JSON.stringify(result)).not.toContain(secret)
      const [row] = await testDb.select().from(integrations).where(eq(integrations.id, result.id))
      expect(row?.status).toBe('active')
      expect(row?.secrets).not.toContain(secret)
      expect(JSON.stringify(decryptSecrets(row!.secrets!))).toContain(secret)
      expect(JSON.stringify(calls.audit.mock.calls)).not.toContain(secret)
      expect(calls.audit).toHaveBeenCalledOnce()
      if ('sendTest' in sample || sample.provider === 'freshdesk')
        expect(calls.guarded).toHaveBeenCalledOnce()
      else if (sample.provider === 'azure_devops')
        expect(calls.azure).toHaveBeenCalledWith(secret, 'acme')
      else if (sample.provider !== 'segment') expect(calls.fetch).toHaveBeenCalledOnce()
      else expect(calls.fetch).not.toHaveBeenCalled()
      await expect(connectProvider(auth, input)).rejects.toMatchObject({
        code: 'INTEGRATION_RECONNECTED',
      })
    }
  )

  it.each([PERMISSIONS.PEOPLE_MANAGE, PERMISSIONS.SEGMENT_MANAGE])(
    'requires %s for Segment before saving',
    async (missing) => {
      const auth = await manager()
      auth.permissions = new Set(ALL_PERMISSIONS.filter((p) => p !== missing))
      await expect(
        connectProvider(
          auth,
          directConnection.parse({ provider: 'segment', incomingSecret: secret })
        )
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining(missing) })
      expect(await testDb.select().from(integrations)).toEqual([])
      expect(calls.audit).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['events', 'WEBHOOK_EVENT_NOT_ALLOWED'],
    ['status', 'FORBIDDEN'],
  ] as const)('checks inherited %s before the direct provider test', async (kind, code) => {
    const auth = await manager()
    const { revision, id } = await saved('ntfy', kind)
    const input = directConnection.parse({
      provider: 'ntfy',
      url: 'https://ntfy.sh/synthetic',
      sendTest: true,
      revision,
    })
    await expect(connectProvider(auth, input)).rejects.toMatchObject({ code })
    expect(calls.guarded).not.toHaveBeenCalled()
    expect(calls.audit).not.toHaveBeenCalled()
    expect((await getInstallation(id)).revision).toBe(revision)
  })

  it.each([
    ['events', 'WEBHOOK_EVENT_NOT_ALLOWED'],
    ['status', 'FORBIDDEN'],
  ] as const)(
    'checks inherited %s before OAuth, reactivation and destination selection',
    async (kind, code) => {
      const auth = await manager()
      const { id, revision } = await saved('slack', kind)
      await expect(authorizeProvider(auth, { provider: 'slack' })).rejects.toMatchObject({ code })
      await expect(
        updateInstallation(auth, id, { revision, enabled: true }, new Headers())
      ).rejects.toMatchObject({ code })
      await expect(
        setDestination(auth, id, { revision, kind: 'channel', destinationId: 'C2' }, new Headers())
      ).rejects.toMatchObject({ code })
      expect(calls.select).not.toHaveBeenCalled()
      expect(calls.audit).not.toHaveBeenCalled()
      expect((await getInstallation(id)).revision).toBe(revision)
    }
  )

  it('rechecks the active channel events omitted from a filter update', async () => {
    const auth = await manager()
    const { id, revision } = await saved('slack', 'events')
    await expect(
      setChannel(
        auth,
        id,
        {
          revision,
          channelId: 'C1',
          events: [{ eventType: 'post.created', enabled: false }],
          boardIds: [],
        },
        new Headers()
      )
    ).rejects.toMatchObject({ code: 'WEBHOOK_EVENT_NOT_ALLOWED' })
    expect(calls.ensure).not.toHaveBeenCalled()
    expect(calls.audit).not.toHaveBeenCalled()
    expect((await getInstallation(id)).mappings).toMatchObject([{ channelId: 'C1', enabled: true }])
  })

  it('shows only channel identifiers and board IDs in a saved webhook mapping', async () => {
    const { id, boardId } = await saved('slack', 'webhook')
    const list = await listIntegrations()
    const detail = await getInstallation(id)
    expect(detail.mappings).toEqual([
      { channelId: null, enabled: true, eventType: 'message.created', boardIds: [boardId] },
    ])
    expect(JSON.stringify({ list, detail })).not.toContain(secret)
  })

  it.each([
    ['events', 'WEBHOOK_EVENT_NOT_ALLOWED'],
    ['status', 'FORBIDDEN'],
  ] as const)(
    'rechecks inherited %s if chat access changes during the provider test',
    async (kind, code) => {
      const auth = await manager(true)
      const { revision, id } = await saved('ntfy', kind)
      calls.guarded.mockImplementationOnce(async () => {
        await testDb
          .update(apiKeys)
          .set({ scopes: JSON.stringify(['write:access', 'write:settings', 'write:feedback']) })
          .where(eq(apiKeys.id, auth.apiKey.id))
        return Response.json({ ok: true })
      })
      const input = directConnection.parse({
        provider: 'ntfy',
        url: 'https://ntfy.sh/synthetic',
        sendTest: true,
        revision,
      })
      await expect(connectProvider(auth, input)).rejects.toMatchObject({ code })
      expect(calls.guarded).toHaveBeenCalledOnce()
      expect(calls.audit).not.toHaveBeenCalled()
      expect((await getInstallation(id)).revision).toBe(revision)
    }
  )

  it('stops before persistence if the approving key is revoked during provider verification', async () => {
    const auth = await manager()
    calls.guarded.mockImplementationOnce(async () => {
      await revokeApiKey(auth.apiKey.id)
      return Response.json({})
    })
    await expect(connectProvider(auth, directConnection.parse(samples[0]))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(calls.audit).not.toHaveBeenCalled()
  })
})
