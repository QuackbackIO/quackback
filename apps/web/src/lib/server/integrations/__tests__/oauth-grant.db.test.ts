import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { seedPerson } from '@/lib/server/__tests__/scope-seed'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  apiKeys,
  eq,
  principal,
  user,
  settings,
  integrations,
  integrationEventMappings,
} from '@/lib/server/db'
import {
  createApiKey,
  rotateApiKey,
  revokeApiKey,
} from '@/lib/server/domains/api-keys/api-key.service'
import { keyInitiator } from '@/lib/server/domains/api-keys/continued-authority'
import { beginIntegrationApproval, claimIntegrationApproval } from '../oauth-grant'

vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (target, key) =>
        key === 'secretKey'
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

const fixture = await createDbTestFixture()
async function start() {
  const principalId = createId('principal'),
    userId = createId('user')
  const [workspace] = await testDb.select().from(settings).limit(1)
  const workspaceId =
    workspace?.id ??
    (
      await testDb
        .insert(settings)
        .values({ name: 'Local', slug: 'local', createdAt: new Date() })
        .returning()
    )[0]!.id
  await testDb.insert(user).values({ id: userId, name: 'Manager', email: userId + '@example.test' })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  const { apiKey } = await createApiKey(
    { name: 'Integrations', scopes: ['write:access', 'write:settings', 'write:feedback'] },
    principalId
  )
  const nonce = await beginIntegrationApproval(keyInitiator(apiKey), 'github')
  return { state: { workspaceId, principalId, nonce, delegated: true }, apiKey }
}

describe.skipIf(!fixture.available)('integration approval and issuer authority', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())
  it('checks the key before and after exchange and consumes the callback once', async () => {
    const { state, apiKey } = await start()
    const claim = await claimIntegrationApproval(state, 'github')
    expect(claim?.expectedInstallation).toBeNull()
    expect(await claim?.stillPermitted()).toBe(true)
    expect(await claimIntegrationApproval(state, 'github')).toBeNull()
    await revokeApiKey(apiKey.id)
    expect(await claim?.stillPermitted()).toBe(false)
  })
  it('checks dashboard grants again after exchange too', async () => {
    const { state } = await start()
    const claim = await claimIntegrationApproval({ ...state, delegated: false }, 'github')
    expect(await claim?.stillPermitted()).toBe(true)
    await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, state.principalId))
    expect(await claim?.stillPermitted()).toBe(false)
  })
  it('requires integration management from an active dashboard teammate', async () => {
    const { state } = await start()
    const reader = await seedPerson('reader', 'member', { keys: [PERMISSIONS.INTEGRATION_VIEW] })
    const manager = await seedPerson('manager', 'member', {
      keys: [PERMISSIONS.INTEGRATION_MANAGE],
    })
    const consent = { ...state, delegated: false }
    expect(
      await claimIntegrationApproval({ ...consent, principalId: reader.id }, 'github')
    ).toBeNull()
    expect(
      await claimIntegrationApproval({ ...consent, principalId: manager.id }, 'github')
    ).not.toBeNull()
  })
  it('rechecks the permissions required to resume saved mappings for a dashboard reconnect', async () => {
    const { state } = await start()
    const manager = await seedPerson('manager', 'member', {
      keys: [PERMISSIONS.INTEGRATION_MANAGE],
    })
    const consent = { ...state, delegated: false, principalId: manager.id }
    const claim = await claimIntegrationApproval(consent, 'github')
    expect(await claim?.stillPermitted()).toBe(true)
    await testDb
      .insert(integrations)
      .values({ integrationType: 'github', status: 'active', config: { statusSyncEnabled: true } })
    expect(await claim?.stillPermitted()).toBe(false)
  })
  it('keeps a connection created while provider authorization was outstanding', async () => {
    const { state } = await start()
    const claim = await claimIntegrationApproval(state, 'github')
    expect(claim?.expectedInstallation).toBeNull()
    const [initial] = await testDb
      .insert(integrations)
      .values({ integrationType: 'github', status: 'active', config: { workspaceName: 'Other' } })
      .returning()
    const { saveIntegration } = await import('../save')
    await expect(
      saveIntegration('github', {
        principalId: state.principalId,
        expectedInstallation: claim!.expectedInstallation,
        config: { workspaceName: 'Replacement' },
      })
    ).rejects.toMatchObject({ code: 'INTEGRATION_RECONNECTED' })
    expect(
      await testDb.query.integrations.findFirst({ where: eq(integrations.id, initial!.id) })
    ).toEqual(initial)
  })
  it.each(['sync', 'events'] as const)(
    'checks inherited %s under the dashboard save lock',
    async (kind) => {
      const { state } = await start()
      const [initial] = await testDb
        .insert(integrations)
        .values({
          integrationType: 'github',
          status: 'active',
          config: kind === 'sync' ? { ticketPushStatusMappings: { open: 'Active' } } : {},
        })
        .returning()
      if (kind === 'events') {
        await testDb.insert(integrationEventMappings).values({
          integrationId: initial!.id,
          eventType: 'message.created',
          actionType: 'send_message',
          enabled: true,
        })
      }
      const { saveIntegration } = await import('../save')
      await expect(
        saveIntegration('github', {
          principalId: state.principalId,
          permissions: [PERMISSIONS.INTEGRATION_MANAGE],
          config: { workspaceName: 'Replacement' },
        })
      ).rejects.toMatchObject({ code: kind === 'sync' ? 'FORBIDDEN' : 'WEBHOOK_EVENT_NOT_ALLOWED' })
      expect(
        await testDb.query.integrations.findFirst({ where: eq(integrations.id, initial!.id) })
      ).toEqual(initial)
    }
  )
  it('does not redirect an existing workspace-wide chat feed with a feedback-only key', async () => {
    const { state, apiKey } = await start()
    const [row] = await testDb
      .insert(integrations)
      .values({ integrationType: 'slack', status: 'active' })
      .returning()
    await testDb.insert(integrationEventMappings).values({
      integrationId: row!.id,
      eventType: 'message.created',
      actionType: 'send_message',
      enabled: true,
    })
    const nonce = await beginIntegrationApproval(keyInitiator(apiKey), 'slack')
    expect(await claimIntegrationApproval({ ...state, nonce }, 'slack')).toBeNull()
    expect(await claimIntegrationApproval({ ...state, delegated: false }, 'slack')).not.toBeNull()
  })
  it.each([
    'revoked',
    'rotated',
    'expired',
    'lost grant',
    'lost scope',
    'different provider',
    'workspace',
    'owner',
    'reconnected',
    'missing',
  ])('rejects %s', async (change) => {
    const { state, apiKey } = await start()
    if (change === 'revoked') await revokeApiKey(apiKey.id)
    if (change === 'rotated') await rotateApiKey(apiKey.id)
    if (change === 'expired')
      await testDb
        .update(apiKeys)
        .set({ expiresAt: new Date(0) })
        .where(eq(apiKeys.id, apiKey.id))
    if (change === 'lost scope')
      await testDb
        .update(apiKeys)
        .set({ scopes: '["write:feedback","write:settings"]' })
        .where(eq(apiKeys.id, apiKey.id))
    if (change === 'lost grant')
      await testDb
        .update(principal)
        .set({ role: 'user' })
        .where(eq(principal.id, state.principalId))
    if (change === 'workspace') state.workspaceId = createId('workspace')
    if (change === 'owner') state.principalId = createId('principal')
    if (change === 'missing') state.nonce = 'missing'
    if (change === 'reconnected')
      await testDb
        .insert(integrations)
        .values({ integrationType: 'github', connectedAt: new Date() })
    expect(
      await claimIntegrationApproval(state, change === 'different provider' ? 'slack' : 'github')
    ).toBeNull()
  })
})
