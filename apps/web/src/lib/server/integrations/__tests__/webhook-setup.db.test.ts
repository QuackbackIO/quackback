import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('../install-registry', () => ({ unregisterInstall: vi.fn() }))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-review-key-32-characters-only',
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = { validator: () => builder, handler: (handler: unknown) => handler }
    return builder
  },
}))
vi.mock('@/lib/server/functions/auth-helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: vi.fn(async () => ({
    permissions: (await import('../sync-permissions')).syncPermissions,
  })),
}))
import { createHmac } from 'node:crypto'
import { integrations, integrationSyncOperations, eq, sql } from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import { isInsideDbTransaction } from '@/lib/server/workspaces/after-commit'
import { personalContext } from '@/lib/server/domains/api/__tests__/personal-context'
import { setDestination } from '@/lib/server/domains/api/integrations'
import { updateInstallation, disconnectInstallation } from '../management'
import { installationRevision } from '../sync/identity'
import { encryptSecrets } from '../encryption'
import { enableStatusSyncFn, disableStatusSyncFn } from '@/lib/server/functions/status-sync'
import { handleInboundWebhook } from '../inbound-webhook-handler'
import * as registration from '../webhook-registration'

const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: { logQuery: (query) => statements.push(query) },
})
describe.skipIf(!fixture.available)('webhook setup through the shared provider contract', () => {
  beforeEach(async () => {
    statements.length = 0
    await fixture.begin()
    vi.spyOn(globalThis, 'fetch')
    vi.spyOn(registration, 'buildWebhookCallbackUrl').mockImplementation(
      (provider) => `https://tenant.example/api/integrations/${provider}/webhook`
    )
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fixture.rollback()
  })
  afterAll(fixture.close)
  async function seed(
    provider = 'asana',
    token = 'fake-token',
    config: Record<string, unknown> = { channelId: 'project-1' }
  ) {
    return (
      await testDb
        .insert(integrations)
        .values({
          integrationType: provider,
          status: 'active',
          config,
          secrets: encryptSecrets({ accessToken: token }),
        })
        .returning()
    )[0]
  }
  const hook = { externalWebhookId: '41', webhookSecret: 'original', statusSyncEnabled: true }
  const repo = { ...hook, channelId: 'sample/old' }
  const changeRepo = (id: string) =>
    updateInstallation({ id, config: { channelId: 'sample/new' } }, undefined, ALL_PERMISSIONS)

  function requests() {
    return vi
      .mocked(fetch)
      .mock.calls.map(([url, init]) => [init?.method, new URL(String(url)).pathname])
  }

  async function enableInbox() {
    const { teams, channelAccounts } = await import('@/lib/server/db')
    const [team] = await testDb.insert(teams).values({ name: 'GitHub inbox' }).returning()
    await testDb.insert(channelAccounts).values({
      owningTeamId: team!.id,
      channel: 'github',
      role: 'connection',
    })
  }

  it('requires channel management only when moving a live GitHub inbox', async () => {
    await enableInbox()
    const row = await seed('github', 'token', { ...repo, statusSyncEnabled: false })
    const permissions = [PERMISSIONS.INTEGRATION_MANAGE]
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 42 }))
    const select = (channelId: string) =>
      updateInstallation({ id: row.id, config: { channelId } }, undefined, permissions)
    await select('Sample/Old')
    await expect(select('sample/new')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      requiredPermission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
    })
    expect(fetch).not.toHaveBeenCalled()
    expect((await savedRow(row.id))?.config.channelId).toBe('Sample/Old')
  })

  it('returns the dashboard channel permission denial for a live inbox move', async () => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { updateIntegrationFn } = await import('@/lib/server/functions/integrations')
    await enableInbox()
    const row = await seed('github', 'token', { ...repo, statusSyncEnabled: false })
    vi.mocked(requireAuth).mockResolvedValueOnce({
      scope: 'dashboard',
      principal: { role: 'admin' },
      permissions: [PERMISSIONS.INTEGRATION_MANAGE],
    } as Awaited<ReturnType<typeof requireAuth>>)
    vi.mocked(fetch).mockRejectedValue(new Error('unexpected provider call'))
    await expect(
      updateIntegrationFn({ data: { id: row.id, config: { channelId: 'sample/new' } } })
    ).rejects.toThrow(
      "Access denied: Requires permission 'channel_account.manage', role admin lacks it"
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it('checks the API key scope before listing GitHub repositories for an inbox move', async () => {
    await enableInbox()
    const row = await seed('github', 'token', { ...repo, statusSyncEnabled: false })
    const auth = personalContext(['write:settings', 'write:access'], ...ALL_PERMISSIONS)
    vi.mocked(fetch).mockRejectedValue(new Error('unexpected provider call'))
    await expect(
      setDestination(
        auth,
        row.id,
        {
          revision: installationRevision(row),
          kind: 'repo',
          destinationId: 'sample/new',
        },
        new Headers()
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN', requiredScope: 'write:chat' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('checks the live inbox again when the move takes the lock', async () => {
    const row = await seed('github', 'token', repo)
    const credentials = await import('../token-refresh')
    const original = credentials.getIntegrationAuth
    vi.spyOn(credentials, 'getIntegrationAuth').mockImplementationOnce(async (id) => {
      const result = await original(id)
      await enableInbox()
      return result
    })
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 42 }))
    await changeRepo(row.id)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).events).toContain(
      'issue_comment'
    )
  })

  it('holds the destination lock while updating GitHub inbox events and records failures', async () => {
    const { syncGitHubWebhookEvents } =
      await import('@/lib/server/domains/channel-accounts/github-connection')
    const row = await seed('github', 'token', repo)
    await enableInbox()
    let locked = false
    vi.mocked(fetch).mockImplementation(async () => {
      const locks = await testDb.execute(sql`SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND pid = pg_backend_pid()
        AND objid = (hashtext('integration:github')::bigint & 4294967295)`)
      locked = locks.length > 0
      return new Response(null, { status: 403 })
    })
    await expect(syncGitHubWebhookEvents()).rejects.toThrow(/403/)
    expect((await savedRow(row.id))?.lastError).toMatch(/Webhook update failed/)
    expect(locked).toBe(true)
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 200 }))
    await syncGitHubWebhookEvents()
    expect((await savedRow(row.id))?.lastError).toBeNull()
    expect((await savedRow(row.id))?.config).toEqual(repo)
  })

  async function deferCleanup() {
    const commits = await import('@/lib/server/workspaces/after-commit')
    let cleanup!: () => unknown
    vi.spyOn(commits, 'afterCommit').mockImplementationOnce(async (callback) => {
      cleanup = callback
    })
    return () => cleanup()
  }

  it('keeps the original hook when a move back adopts it before cleanup', async () => {
    const row = await seed('github', 'token', repo)
    const cleanup = await deferCleanup()
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ id: 42 }))
      .mockResolvedValueOnce(Response.json({ id: 41 }))
      .mockResolvedValue(new Response(null, { status: 204 }))
    await changeRepo(row.id)
    await updateInstallation(
      { id: row.id, config: { channelId: repo.channelId } },
      undefined,
      ALL_PERMISSIONS
    )
    await cleanup()
    expect((await savedRow(row.id))?.config.externalWebhookId).toBe('41')
    expect(requests()).toEqual([
      ['POST', '/repos/sample/new/hooks'],
      ['POST', '/repos/sample/old/hooks'],
      ['DELETE', '/repos/sample/new/hooks/42'],
    ])
  })

  it.each(['sync', 'inbox', 'first inbox repository'])(
    'registers the GitHub hook before retiring the old one (%s)',
    async (mode) => {
      const inbox = mode !== 'sync'
      const first = mode === 'first inbox repository'
      if (inbox) await enableInbox()
      const row = await seed('github', 'token', first ? {} : { ...repo, statusSyncEnabled: !inbox })
      vi.mocked(fetch)
        .mockResolvedValueOnce(Response.json({ id: 42 }))
        .mockResolvedValue(new Response(null, { status: 204 }))
      await changeRepo(row.id)
      expect(requests()).toEqual([
        ['POST', '/repos/sample/new/hooks'],
        ...(first ? [] : [['DELETE', '/repos/sample/old/hooks/41']]),
      ])
      const request = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body))
      expect(request.events).toEqual(inbox ? ['issues', 'issue_comment'] : ['issues'])
      expect(request.config.secret).toBeTruthy()
      expect((await savedRow(row.id))?.config).toMatchObject({
        channelId: 'sample/new',
        externalWebhookId: '42',
        webhookSecret: request.config.secret,
        ...(first ? {} : { statusSyncEnabled: !inbox }),
      })
    }
  )

  it('removes only the replacement hook if the destination write rolls back', async () => {
    const row = await seed('github', 'token', repo)
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 42 }))
    // The duplicate key makes the mappings upsert fail after registration.
    const event = { eventType: 'post.created', enabled: true }
    await expect(
      updateInstallation(
        {
          id: row.id,
          config: { channelId: 'sample/new' },
          eventMappings: [event, event],
        },
        undefined,
        ALL_PERMISSIONS
      )
    ).rejects.toThrow()
    expect((await savedRow(row.id))?.config).toEqual(repo)
    expect(requests()).toEqual([
      ['POST', '/repos/sample/new/hooks'],
      ['DELETE', '/repos/sample/new/hooks/42'],
    ])
  })

  it('refuses a board-only move without permission to resume status sync', async () => {
    const row = await seed('trello', 'token', { ...hook, boardId: 'one', apiKey: 'key' })
    vi.mocked(fetch).mockRejectedValue(new Error('unexpected provider call'))
    await expect(
      updateInstallation({ id: row.id, config: { boardId: 'two' } }, undefined, [])
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([403, 201])(
    'keeps the working repository when registration returns no hook (%s)',
    async (status) => {
      const row = await seed('github', 'token', repo)
      vi.mocked(fetch).mockResolvedValue(
        Response.json({ message: 'private provider detail' }, { status })
      )
      await expect(changeRepo(row.id)).rejects.toThrow(/webhook/i)
      expect((await savedRow(row.id))?.config).toEqual(repo)
      expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(['POST'])
    }
  )

  it('keeps the new hook and flags a failed retirement of the old one', async () => {
    const row = await seed('github', 'token', repo)
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ id: 42 }))
      .mockResolvedValue(new Response(null, { status: 403 }))
    await changeRepo(row.id)
    const saved = await savedRow(row.id)
    expect(saved?.lastError).toMatch(/previous webhook/i)
    expect(saved?.config).toMatchObject({ channelId: 'sample/new', externalWebhookId: '42' })
  })

  it('keeps an adopted GitHub hook if the provider returns the same id', async () => {
    const row = await seed('github', 'token', repo)
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 41 }))
    await changeRepo(row.id)
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(['POST'])
    expect((await savedRow(row.id))?.config).toMatchObject({
      channelId: 'sample/new',
      externalWebhookId: '41',
    })
  })

  it('moves an Asana project with its new signing secret', async () => {
    const row = await seed('asana', 'token', {
      ...hook,
      channelId: 'first',
      webhookSecretFromProvider: true,
    })
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ data: { gid: '42' }, 'X-Hook-Secret': 'issued' })
    )
    await updateInstallation(
      { id: row.id, config: { channelId: 'second' } },
      undefined,
      ALL_PERMISSIONS
    )
    expect((await savedRow(row.id))?.config).toMatchObject({
      externalWebhookId: '42',
      webhookSecret: 'issued',
      webhookSecretFromProvider: true,
    })
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).data.resource).toBe(
      'second'
    )
    expect(String(vi.mocked(fetch).mock.calls[1]![0])).toMatch(/webhooks\/41$/)
  })

  it('moves a Jira label hook only when the project changes and resets its refresh schedule', async () => {
    const row = await seed('jira', 'token', {
      ...hook,
      cloudId: 'site',
      channelId: '100:1',
      statusSyncEnabled: false,
      labelToPost: { enabled: true },
      externalWebhookExpiresAt: 'old',
      externalWebhookRetryAt: 'old',
    })
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ webhookRegistrationResult: [{ createdWebhookId: 42 }] })
    )
    const select = (channelId: string) =>
      updateInstallation({ id: row.id, config: { channelId } }, undefined, ALL_PERMISSIONS)
    await select('100:2')
    expect(fetch).not.toHaveBeenCalled()
    await select('200:2')
    expect((await savedRow(row.id))?.config).toMatchObject({
      externalWebhookId: '42',
      statusSyncEnabled: false,
    })
    expect((await savedRow(row.id))?.config).not.toHaveProperty('externalWebhookExpiresAt')
    expect((await savedRow(row.id))?.config).not.toHaveProperty('externalWebhookRetryAt')
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).webhooks).toEqual([
      { jqlFilter: 'project = 200', events: ['jira:issue_updated', 'jira:issue_created'] },
    ])
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]![1]?.body))).toEqual({
      webhookIds: [41],
    })
  })

  it('moves a Linear team without reclaiming the working callback URL', async () => {
    const original = 'https://tenant.example/api/integrations/linear/webhook'
    const row = await seed('linear', 'token', {
      ...hook,
      channelId: 'first',
      webhookCallbackUrl: original,
    })
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({ data: { webhookCreate: { success: true, webhook: { id: '42' } } } })
      )
      .mockResolvedValueOnce(Response.json({ data: { webhookDelete: { success: true } } }))
    await updateInstallation(
      { id: row.id, config: { channelId: 'second' } },
      undefined,
      ALL_PERMISSIONS
    )
    expect((await savedRow(row.id))?.config).toMatchObject({ externalWebhookId: '42' })
    expect((await savedRow(row.id))?.lastError).toBeNull()
    const input = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).variables.input
    expect(input.teamId).toBe('second')
    expect(input.url).not.toBe(original)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]![1]?.body)).variables.id).toBe('41')
  })

  it('moves the Trello hook on a board change but keeps it for another list on the same board', async () => {
    const row = await seed('trello', 'token', {
      ...hook,
      apiKey: 'key',
      boardId: 'one',
      channelId: 'list',
    })
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: '42' }))
    const select = (boardId: string) =>
      updateInstallation(
        { id: row.id, config: { boardId, channelId: 'other' } },
        undefined,
        ALL_PERMISSIONS
      )
    await select('one')
    expect(fetch).not.toHaveBeenCalled()
    await select('two')
    expect((await savedRow(row.id))?.config).toMatchObject({ externalWebhookId: '42' })
    expect(new URL(String(vi.mocked(fetch).mock.calls[0]![0])).searchParams.get('idModel')).toBe(
      'two'
    )
    expect(new URL(String(vi.mocked(fetch).mock.calls[1]![0])).pathname).toBe('/1/webhooks/41')
  })

  async function expiredAsana() {
    const credentials =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    vi.spyOn(credentials, 'getPlatformCredentials').mockResolvedValue({
      clientId: 'client',
      clientSecret: 'secret',
    })
    const [row] = await testDb
      .insert(integrations)
      .values({
        integrationType: 'asana',
        status: 'active',
        config: { ...hook, channelId: 'first', tokenExpiresAt: new Date(0).toISOString() },
        secrets: encryptSecrets({ accessToken: 'old', refreshToken: 'rotate' }),
      })
      .returning()
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ access_token: 'fresh', expires_in: 3600 }))
      .mockResolvedValue(new Response(null, { status: 204 }))
    return row!
  }

  it('checks status authority before refreshing a destination token', async () => {
    const row = await expiredAsana()
    await expect(
      updateInstallation({ id: row.id, config: { channelId: 'second' } }, undefined, [])
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps a hook adopted by a reconnect before disconnect cleanup', async () => {
    const config = { ...hook, boardId: 'one', apiKey: 'key' }
    const row = await seed('trello', 'token', config)
    const cleanup = await deferCleanup()
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }))
    await disconnectInstallation({ id: row.id })
    await seed('trello', 'new-token', config)
    await cleanup()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('locks the Jira row on the first read under the provider lock before disconnect', async () => {
    const row = await seed('jira', 'token', { ...hook, cloudId: 'site' })
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }))
    await disconnectInstallation({ id: row.id }, installationRevision(row))
    const lock = statements.findIndex((query) => query.includes('pg_advisory_xact_lock'))
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(statements[lock + 1]).toMatch(/from "?integrations"?.*for update/i)
  })

  it('accepts only its own refresh on disconnect and deletes with fresh credentials', async () => {
    const row = await expiredAsana()
    await expect(disconnectInstallation({ id: row.id }, 'stale')).rejects.toMatchObject({
      code: 'INTEGRATION_RECONNECTED',
    })
    expect(fetch).not.toHaveBeenCalled()
    await disconnectInstallation({ id: row.id }, installationRevision(row))
    expect(await savedRow(row.id)).toBeUndefined()
    const deletion = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'DELETE')
    expect(new Headers(deletion?.[1]?.headers).get('authorization')).toBe('Bearer fresh')
  })

  it('still disconnects if the stored credentials cannot be read for cleanup', async () => {
    const row = await expiredAsana()
    await testDb
      .update(integrations)
      .set({ secrets: 'unreadable' })
      .where(eq(integrations.id, row.id))
    await disconnectInstallation({ id: row.id })
    expect(await savedRow(row.id)).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a disconnect if the reviewed installation changed after refresh', async () => {
    const row = await expiredAsana()
    const credentials = await import('../token-refresh')
    const original = credentials.getIntegrationAuth
    vi.spyOn(credentials, 'getIntegrationAuth').mockImplementationOnce(async (id) => {
      const result = await original(id)
      await testDb
        .update(integrations)
        .set({ updatedAt: new Date(Date.now() + 5000) })
        .where(eq(integrations.id, id))
      return result
    })
    await expect(
      disconnectInstallation({ id: row.id }, installationRevision(row))
    ).rejects.toMatchObject({ code: 'INTEGRATION_RECONNECTED' })
    expect(await savedRow(row.id)).toBeDefined()
    expect(requests().map(([method]) => method)).toEqual(['POST'])
  })

  it.each([
    ['asana', 403, {}],
    ['clickup', 403, {}],
    ['linear', 403, { data: { webhookDelete: { success: true } } }],
    [
      'linear',
      200,
      { errors: [{ message: 'denied' }], data: { webhookDelete: { success: true } } },
    ],
    ['linear', 200, { data: { webhookDelete: { success: false } } }],
  ] as const)('flags a rejected %s deletion (%s, %j)', async (provider, status, body) => {
    const { switchSync } = await import('../status-sync')
    const row = await seed(provider, 'token', hook)
    vi.mocked(fetch).mockResolvedValue(Response.json(body, { status }))
    expect(await switchSync(row.id, false, provider)).toMatchObject({ cleanupRequired: true })
  })

  it.each(['github', 'asana', 'clickup', 'jira', 'linear', 'trello'])(
    'removes the %s hook after disconnect commits, even if cleanup fails',
    async (provider) => {
      const credentials =
        await import('@/lib/server/domains/platform-credentials/platform-credential.service')
      vi.spyOn(credentials, 'getPlatformCredentials').mockResolvedValue({
        clientId: 'client',
        clientSecret: 'secret',
      })
      const row = await seed(provider, 'token', { ...repo, apiKey: 'key', cloudId: 'site' })
      const insideTransaction: boolean[] = []
      vi.mocked(fetch).mockImplementation(async () => {
        insideTransaction.push(isInsideDbTransaction())
        throw new Error('provider unavailable')
      })
      await disconnectInstallation({ id: row.id })
      expect(await savedRow(row.id)).toBeUndefined()
      expect(statements.filter((query) => query.includes('pg_advisory_xact_lock'))).toHaveLength(2)
      expect(insideTransaction[0]).toBe(true)
      const [cleanup, revoke] = requests()
      if (provider === 'linear') {
        expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).variables.id).toBe('41')
      } else if (provider === 'jira') {
        expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body))).toEqual({
          webhookIds: [41],
        })
      } else {
        expect(cleanup).toEqual(['DELETE', expect.stringMatching(/hooks?\/41$/)])
      }
      if (provider === 'github') {
        expect(cleanup[1]).toBe('/repos/sample/old/hooks/41')
        expect(revoke).toEqual(['DELETE', '/applications/client/token'])
      }
    }
  )

  it.each([false, true])(
    'uses the GitHub inbox decision outside the provider transaction (%s)',
    async (inbox) => {
      const connection = await import('@/lib/server/domains/channel-accounts/github-connection')
      const lookup = vi.spyOn(connection, 'getLiveGitHubConnectionAccount')
      if (inbox) await enableInbox()
      const { switchSync } = await import('../status-sync')
      const row = await seed('github', 'token', { channelId: 'acme/project' })
      vi.mocked(fetch).mockResolvedValue(Response.json({ id: 42 }, { status: 201 }))
      await switchSync(row.id, true, 'github')
      expect(lookup).toHaveBeenCalledTimes(1)
      expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body)).events).toEqual(
        inbox ? ['issues', 'issue_comment'] : ['issues']
      )
      expect((await savedRow(row.id))?.config).toMatchObject({
        statusSyncEnabled: true,
        externalWebhookId: '42',
      })
    }
  )

  it.each(['dashboard', 'api'])(
    'accepts its own token refresh on the first %s toggle',
    async (caller) => {
      const { switchSync } = await import('../status-sync')
      const { getIntegration } = await import('../index')
      const refresh = vi
        .spyOn(getIntegration('linear')!, 'refreshToken')
        .mockResolvedValue({ accessToken: 'fresh', expiresIn: 3600 })
      const [row] = await testDb
        .insert(integrations)
        .values({
          integrationType: 'linear',
          status: 'active',
          updatedAt: new Date(10000),
          config: {
            channelId: 'team',
            statusSyncEnabled: true,
            tokenExpiresAt: new Date(0).toISOString(),
          },
          secrets: encryptSecrets({ accessToken: 'old', refreshToken: 'rotate' }),
        })
        .returning()
      const revision = installationRevision(row!)
      await switchSync(row!.id, false, 'linear', caller === 'api' ? revision : undefined)
      expect(refresh).toHaveBeenCalledTimes(1)
      expect((await savedRow(row!.id))?.config).not.toHaveProperty('statusSyncEnabled')
      await expect(switchSync(row!.id, true, 'linear', revision)).rejects.toMatchObject({
        code: 'INTEGRATION_RECONNECTED',
      })
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  it.each(['dashboard', 'api'])(
    'preserves the %s revision check when a destination changed during refresh',
    async (caller) => {
      const { switchSync } = await import('../status-sync')
      const { getIntegration } = await import('../index')
      vi.spyOn(getIntegration('linear')!, 'refreshToken').mockResolvedValue({
        accessToken: 'fresh',
        expiresIn: 3600,
      })
      const [row] = await testDb
        .insert(integrations)
        .values({
          integrationType: 'linear',
          status: 'active',
          updatedAt: new Date(10000),
          config: {
            channelId: 'team',
            statusSyncEnabled: true,
            tokenExpiresAt: new Date(0).toISOString(),
          },
          secrets: encryptSecrets({ accessToken: 'old', refreshToken: 'rotate' }),
        })
        .returning()
      const credentials = await import('../token-refresh')
      const original = credentials.getIntegrationAuth
      vi.spyOn(credentials, 'getIntegrationAuth').mockImplementationOnce(async (id) => {
        const result = await original(id)
        await testDb
          .update(integrations)
          .set({
            config: { ...result.config, channelId: 'changed' },
            updatedAt: new Date(Date.now() + 5000),
          })
          .where(eq(integrations.id, id))
        return result
      })
      await expect(
        switchSync(
          row!.id,
          false,
          'linear',
          caller === 'api' ? installationRevision(row!) : undefined
        )
      ).rejects.toMatchObject({ code: 'INTEGRATION_RECONNECTED' })
      expect((await savedRow(row!.id))?.config).toMatchObject({
        channelId: 'changed',
        statusSyncEnabled: true,
      })
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  it('requires full status authority on all five dashboard operations', async () => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { updatePushStatusMappingsFn, updateStatusRulesFn, updateTicketStatusMappingsFn } =
      await import('@/lib/server/functions/status-sync')
    const { syncPermissions } = await import('../sync-permissions')
    const row = await seed('linear')
    const integrationId = row.id
    const data = { integrationId, integrationType: 'linear' }
    vi.mocked(fetch).mockRejectedValue(new Error('unexpected remote call'))
    for (const invoke of [
      () => enableStatusSyncFn({ data }),
      () => disableStatusSyncFn({ data }),
      () => updateStatusRulesFn({ data: { integrationId, rules: [] } }),
      () => updateTicketStatusMappingsFn({ data: { integrationId, ticketStatusMappings: {} } }),
      () =>
        updatePushStatusMappingsFn({
          data: { integrationId, target: 'ticket', pushStatusMappings: {} },
        }),
    ]) {
      for (const missing of syncPermissions) {
        vi.mocked(requireAuth).mockResolvedValueOnce({
          permissions: syncPermissions.filter((p) => p !== missing),
        } as Awaited<ReturnType<typeof requireAuth>>)
        await expect(invoke()).rejects.toMatchObject({
          code: 'FORBIDDEN',
          message: expect.stringContaining('Status sync'),
        })
      }
    }
    expect(fetch).not.toHaveBeenCalled()
    expect((await savedRow(row.id))?.config).toEqual(row.config)
  })

  it('refuses foreign status IDs in both directions and gives malformed maps a domain error', async () => {
    const { changeMappings } = await import('../status-sync')
    const { createId } = await import('@quackback/ids')
    const row = await seed('linear')
    const post = createId('post_status')
    const ticket = createId('ticket_status')
    for (const map of [
      { statusMappings: { Open: post } },
      { pushStatusMappings: { [post]: 'Open' } },
      { ticketStatusMappings: { Open: ticket } },
      { ticketPushStatusMappings: { [ticket]: 'Open' } },
    ]) {
      await expect(changeMappings(row.id, map)).rejects.toMatchObject({
        code: 'SYNC_INVALID_MAPPING',
      })
    }
    await expect(
      changeMappings(row.id, { ticketStatusMappings: { Open: 'invalid' } })
    ).rejects.toMatchObject({ code: 'SYNC_INVALID_MAPPING' })
    expect((await savedRow(row.id))?.config).toEqual(row.config)
  })

  it('does not register a second webhook or enable a paused installation', async () => {
    const { switchSync } = await import('../status-sync')
    const row = await seed('linear', 'token', {
      statusSyncEnabled: true,
      externalWebhookId: 'keep',
    })
    vi.mocked(fetch).mockRejectedValue(new Error('unexpected remote call'))
    await expect(switchSync(row.id, true, 'linear')).rejects.toMatchObject({
      code: 'SYNC_ALREADY_ENABLED',
    })
    await testDb
      .update(integrations)
      .set({ status: 'paused', config: {} })
      .where(eq(integrations.id, row.id))
    await expect(switchSync(row.id, true, 'linear')).rejects.toMatchObject({
      code: 'INTEGRATION_NOT_ACTIVE',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['linear', 'jira'])(
    'shares the %s label webhook across status sync toggles',
    async (provider) => {
      const { switchSync } = await import('../status-sync')
      const saved = {
        labelToPost: { enabled: true, label: 'feedback' },
        webhookSecret: 'stub',
        externalWebhookId: 'hook-shared',
      }
      const integration = await seed(provider, 'fake-token', { ...saved, statusSyncEnabled: false })
      vi.mocked(fetch).mockRejectedValue(new Error('unexpected network'))
      for (const enabled of [true, false, true]) {
        await switchSync(integration.id, enabled, provider)
        expect((await savedRow(integration.id))?.config).toMatchObject({
          ...saved,
          statusSyncEnabled: enabled,
        })
      }
      expect(fetch).not.toHaveBeenCalled()
    }
  )
  it('keeps board rules and their fallback maps intact when updating ticket mappings', async () => {
    const { changeMappings } = await import('../status-sync')
    const saved = { statusRules: [], statusMappings: { Open: null }, pushStatusMappings: {} }
    const integration = await seed('linear', 'fake-token', {
      ...saved,
      ticketStatusMappings: { Old: null },
    })
    for (const maps of [
      { statusMappings: {} },
      { pushStatusMappings: {} },
      { statusMappings: {}, ticketStatusMappings: {} },
    ]) {
      await expect(changeMappings(integration.id, maps)).rejects.toMatchObject({
        code: 'SYNC_USE_BOARD_RULES',
      })
    }
    expect((await savedRow(integration.id))?.config).toMatchObject({
      ...saved,
      ticketStatusMappings: { Old: null },
    })
    await changeMappings(integration.id, { ticketStatusMappings: {} })
    expect((await savedRow(integration.id))?.config).toEqual({ ...saved, ticketStatusMappings: {} })
  })
  it('answers only setup challenges before the active installation lookup', async () => {
    const url = 'https://tenant.example/api/integrations/trello/webhook'
    const head = await handleInboundWebhook(new Request(url, { method: 'HEAD' }), 'trello')
    expect(head.status).toBe(200)
    const event = await handleInboundWebhook(
      new Request(url, { method: 'POST', body: '{}' }),
      'trello'
    )
    expect(event.status).toBe(404)
    expect(await event.text()).toBe('Integration not configured')
    expect(fetch).not.toHaveBeenCalled()
  })
  it('completes the first Asana handshake and verifies events with the provider-issued secret', async () => {
    const integration = await seed()
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://app.asana.com/api/1.0/webhooks')
      expect(init?.method).toBe('POST')
      const target = JSON.parse(String(init?.body)).data.target
      const handshake = await handleInboundWebhook(
        new Request(target, {
          method: 'POST',
          headers: { 'X-Hook-Secret': 'provider-secret' },
          body: '{}',
        }),
        'asana'
      )
      expect(handshake.status).toBe(200)
      expect(handshake.headers.get('X-Hook-Secret')).toBe('provider-secret')
      return Response.json(
        { data: { gid: 'webhook-1' }, 'X-Hook-Secret': 'provider-secret' },
        { status: 201 }
      )
    })
    expect(
      await enableStatusSyncFn({
        data: { integrationId: integration.id, integrationType: 'asana' },
      })
    ).toMatchObject({ success: true, isManual: false })
    const saved = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(saved?.config).toMatchObject({
      externalWebhookId: 'webhook-1',
      webhookSecret: 'provider-secret',
      statusSyncEnabled: true,
    })
    const body = JSON.stringify({ events: [] })
    const received = await handleInboundWebhook(
      new Request('https://tenant.example/api/integrations/asana/webhook', {
        method: 'POST',
        headers: {
          'X-Hook-Signature': createHmac('sha256', 'provider-secret').update(body).digest('hex'),
        },
        body,
      }),
      'asana'
    )
    expect(received.status).toBe(200)
    expect(
      await testDb.query.integrationSyncOperations.findMany({
        where: eq(integrationSyncOperations.integrationId, integration.id),
      })
    ).toHaveLength(1)
  })
  it('cannot replace a configured secret through an unsolicited handshake', async () => {
    const integration = await seed()
    await testDb
      .update(integrations)
      .set({ config: { webhookSecret: 'saved-secret' } })
      .where(eq(integrations.id, integration.id))
    await handleInboundWebhook(
      new Request('https://tenant.example/api/integrations/asana/webhook', {
        method: 'POST',
        headers: { 'X-Hook-Secret': 'attacker-secret' },
        body: '{}',
      }),
      'asana'
    )
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).toEqual({ webhookSecret: 'saved-secret' })
    expect(
      await testDb.query.integrationSyncOperations.findMany({
        where: eq(integrationSyncOperations.integrationId, integration.id),
      })
    ).toHaveLength(0)
  })
  it('does not enable Asana if its authenticated registration response omits the signing secret', async () => {
    const integration = await seed()
    vi.mocked(fetch).mockResolvedValue(Response.json({ data: { gid: 'webhook-1' } }))
    await expect(
      enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'asana' } })
    ).rejects.toThrow('signing secret')
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
  })
  it('keeps the signing secret ClickUp issues and accepts deliveries it signs', async () => {
    const integration = await seed('clickup', 'clickup-token', {
      teamId: 'team-1',
      spaceId: 'space-1',
      channelId: 'list-1',
    })
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === 'https://api.clickup.com/api/v2/team') {
        return Response.json({ teams: [{ id: 'team-1', name: 'Acme' }] })
      }
      expect(url).toBe('https://api.clickup.com/api/v2/team/team-1/webhook')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toMatchObject({
        endpoint: 'https://tenant.example/api/integrations/clickup/webhook',
        events: ['taskStatusUpdated'],
      })
      return Response.json({
        id: 'clickup-hook-1',
        webhook: { id: 'clickup-hook-1', secret: 'CLICKUPISSUEDSECRET' },
      })
    })
    expect(
      await enableStatusSyncFn({
        data: { integrationId: integration.id, integrationType: 'clickup' },
      })
    ).toMatchObject({ success: true, isManual: false })
    const saved = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(saved?.config).toMatchObject({
      externalWebhookId: 'clickup-hook-1',
      webhookSecret: 'CLICKUPISSUEDSECRET',
      webhookSecretFromProvider: true,
      statusSyncEnabled: true,
    })
    const body = JSON.stringify({ event: 'taskCreated', webhook_id: 'clickup-hook-1' })
    const received = await handleInboundWebhook(
      new Request('https://tenant.example/api/integrations/clickup/webhook', {
        method: 'POST',
        headers: {
          'X-Signature': createHmac('sha256', 'CLICKUPISSUEDSECRET').update(body).digest('hex'),
        },
        body,
      }),
      'clickup'
    )
    expect(received.status).toBe(200)
  })
  it('does not enable ClickUp if its registration response omits the signing secret', async () => {
    const integration = await seed('clickup', 'clickup-token', { teamId: 'team-1' })
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).endsWith('/team')
        ? Response.json({ teams: [{ id: 'team-1', name: 'Acme' }] })
        : Response.json({ id: 'clickup-hook-1', webhook: { id: 'clickup-hook-1' } })
    )
    await expect(
      enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'clickup' } })
    ).rejects.toThrow('signing secret')
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
  })
  it('registers the ClickUp webhook on the workspace even after a space was saved over its id', async () => {
    // Before spaceId existed, choosing a space overwrote teamId with the space id.
    const integration = await seed('clickup', 'clickup-token', {
      teamId: 'space-9',
      channelId: 'list-1',
    })
    const urls: string[] = []
    vi.mocked(fetch).mockImplementation(async (input) => {
      urls.push(String(input))
      if (String(input).endsWith('/team')) {
        return Response.json({ teams: [{ id: 'team-1', name: 'Acme' }] })
      }
      return Response.json({ id: 'clickup-hook-1', webhook: { id: 'clickup-hook-1', secret: 'S' } })
    })
    await enableStatusSyncFn({
      data: { integrationId: integration.id, integrationType: 'clickup' },
    })
    expect(urls).toContain('https://api.clickup.com/api/v2/team/team-1/webhook')
    expect(urls.some((u) => u.includes('space-9'))).toBe(false)
  })
  it('forgets the provider secret marker when status sync is turned off', async () => {
    const integration = await seed('clickup', 'clickup-token', {
      teamId: 'team-1',
      statusSyncEnabled: true,
      webhookSecret: 'S',
      webhookSecretFromProvider: true,
      externalWebhookId: 'clickup-hook-1',
    })
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 200 }))
    await disableStatusSyncFn({
      data: { integrationId: integration.id, integrationType: 'clickup' },
    })
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).toEqual({ teamId: 'team-1' })
  })
  it('reports manual setup even when the connection has an access token', async () => {
    const integration = await seed('shortcut')
    expect(
      await enableStatusSyncFn({
        data: { integrationId: integration.id, integrationType: 'shortcut' },
      })
    ).toMatchObject({ isManual: true })
    expect(fetch).not.toHaveBeenCalled()
  })
  it('registers the Trello webhook on the chosen board and remembers the callback URL', async () => {
    const integration = await seed('trello', 'trello-token', {
      apiKey: 'trello-key',
      boardId: 'board-1',
      channelId: 'list-1',
    })
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: 'trello-hook-1' }))
    expect(
      await enableStatusSyncFn({
        data: { integrationId: integration.id, integrationType: 'trello' },
      })
    ).toMatchObject({ success: true, isManual: false })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [input, init] = vi.mocked(fetch).mock.calls[0]
    const url = new URL(String(input))
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://api.trello.com/1/tokens/trello-token/webhooks'
    )
    expect(init?.method).toBe('POST')
    const sent = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')))
    expect({ ...Object.fromEntries(url.searchParams), ...sent }).toMatchObject({
      key: 'trello-key',
      idModel: 'board-1',
      callbackURL: 'https://tenant.example/api/integrations/trello/webhook',
    })
    const saved = await testDb.query.integrations.findFirst({
      where: eq(integrations.id, integration.id),
    })
    expect(saved?.config).toMatchObject({
      externalWebhookId: 'trello-hook-1',
      webhookCallbackUrl: 'https://tenant.example/api/integrations/trello/webhook',
      statusSyncEnabled: true,
    })
  })
  it('refuses Trello status sync before a board is chosen', async () => {
    const integration = await seed('trello', 'trello-token', { apiKey: 'trello-key' })
    await expect(
      enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'trello' } })
    ).rejects.toThrow('Choose a board first')
    expect(fetch).not.toHaveBeenCalled()
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
  })
  it('explains a failed Trello reachability check in plain words', async () => {
    const integration = await seed('trello', 'trello-token', {
      apiKey: 'trello-key',
      boardId: 'board-1',
    })
    vi.mocked(fetch).mockResolvedValue(
      new Response('URL (https://tenant.example/...) did not return 200 status code, got 404', {
        status: 400,
      })
    )
    const error = await enableStatusSyncFn({
      data: { integrationId: integration.id, integrationType: 'trello' },
    }).catch((e: unknown) => e as Error)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain("Trello could not reach this workspace's address")
    expect(String(((error as Error).cause as Error | undefined)?.message)).toContain(
      'did not return 200 status code, got 404'
    )
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
  })
  it('adopts the Trello webhook left behind for the same board and callback URL', async () => {
    const integration = await seed('trello', 'trello-token', {
      apiKey: 'trello-key',
      boardId: 'board-1',
    })
    const callback = 'https://tenant.example/api/integrations/trello/webhook'
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      expect(url.pathname).toBe('/1/tokens/trello-token/webhooks')
      if (init?.method === 'POST') {
        return new Response('A webhook with that callback, model, and token already exists', {
          status: 400,
        })
      }
      expect(url.searchParams.get('key')).toBe('trello-key')
      expect(url.searchParams.get('token')).toBe('trello-token')
      return Response.json([
        { id: 'other-board', idModel: 'board-2', callbackURL: callback },
        { id: 'other-url', idModel: 'board-1', callbackURL: 'https://elsewhere.example/hook' },
        { id: 'left-behind', idModel: 'board-1', callbackURL: callback },
      ])
    })
    await enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'trello' } })
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).toMatchObject({ externalWebhookId: 'left-behind', statusSyncEnabled: true })
  })
  const TRELLO_CALLBACK = 'https://tenant.example/api/integrations/trello/webhook'
  const DUPLICATE = 'A webhook with that callback, model, and token already exists'
  async function seedTrello() {
    return seed('trello', 'trello-token', { apiKey: 'trello-key', boardId: 'board-1' })
  }
  async function enableTrello(id: string) {
    return enableStatusSyncFn({ data: { integrationId: id, integrationType: 'trello' } }).then(
      (): Error & { code?: string } => new Error('status sync was enabled'),
      (e: unknown) => e as Error & { code?: string }
    )
  }
  async function savedRow(id: string) {
    return testDb.query.integrations.findFirst({ where: eq(integrations.id, id as never) })
  }
  it('reports a Trello duplicate it cannot find as an existing webhook', async () => {
    const integration = await seedTrello()
    const listed: string[] = []
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') return new Response(DUPLICATE, { status: 400 })
      listed.push(String(input))
      return Response.json([
        { id: 'other-board', idModel: 'board-2', callbackURL: TRELLO_CALLBACK, active: true },
        { id: 'other-url', idModel: 'board-1', callbackURL: 'https://x.example/', active: true },
        { id: 'inactive', idModel: 'board-1', callbackURL: TRELLO_CALLBACK, active: false },
        null,
      ])
    })
    const error = await enableTrello(integration.id)
    expect(error).toMatchObject({ code: 'STATUS_SYNC_WEBHOOK_EXISTS' })
    expect(listed).toHaveLength(1)
    expect(new URL(listed[0]).pathname).toBe('/1/tokens/trello-token/webhooks')
    expect((await savedRow(integration.id))?.config).not.toHaveProperty('statusSyncEnabled')
  })
  it.each([
    ['answers with an error', async () => new Response('boom', { status: 500 })],
    [
      'cannot be reached',
      async () => {
        throw Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' })
      },
    ],
  ])(
    'reports a Trello duplicate as an existing webhook when the webhook list %s',
    async (_label, listResponse) => {
      const integration = await seedTrello()
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        init?.method === 'POST' ? new Response(DUPLICATE, { status: 400 }) : listResponse()
      )
      expect(await enableTrello(integration.id)).toMatchObject({
        code: 'STATUS_SYNC_WEBHOOK_EXISTS',
      })
    }
  )
  it('never reports or logs the Trello token or key', async () => {
    const { logger } = await import('@/lib/server/logger')
    const logged: unknown[] = []
    const capture = (...args: unknown[]) => void logged.push(args)
    vi.spyOn(logger, 'child').mockReturnValue({
      info: capture,
      warn: capture,
      error: capture,
      debug: capture,
    } as never)
    const integration = await seedTrello()
    vi.mocked(fetch).mockResolvedValue(
      new Response(`invalid key trello-key for token trello-token ${'x'.repeat(2000)}`, {
        status: 401,
      })
    )
    const refused = await enableTrello(integration.id)
    const leak = /trello-token|trello-key/
    expect(refused.message).not.toMatch(leak)
    expect(refused.message.length).toBeLessThan(700)
    expect(refused.message).toContain('[token]')
    const stored = (await savedRow(integration.id))?.lastError ?? ''
    expect(stored).toContain('Webhook registration failed')
    expect(stored).not.toMatch(leak)
    expect(logged.length).toBeGreaterThan(0)
    expect(JSON.stringify(logged)).not.toMatch(leak)

    vi.mocked(fetch).mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        code: 'ECONNREFUSED',
        path: 'https://api.trello.com/1/tokens/trello-token/webhooks?key=trello-key',
      })
    )
    const unreachable = await enableTrello(integration.id)
    expect(unreachable.message).toContain('Trello request failed: ECONNREFUSED')
    expect(unreachable.message).not.toMatch(leak)
    expect(JSON.stringify(unreachable, Object.getOwnPropertyNames(unreachable))).not.toMatch(leak)
    expect(String((unreachable.cause as Error | undefined)?.message ?? '')).not.toMatch(leak)
    expect((await savedRow(integration.id))?.lastError ?? '').not.toMatch(leak)
  })
  it('deletes the Trello webhook and forgets the callback URL when status sync is turned off', async () => {
    const integration = await seed('trello', 'trello-token', {
      apiKey: 'trello-key',
      boardId: 'board-1',
      statusSyncEnabled: true,
      webhookSecret: 'whsec',
      externalWebhookId: 'trello-hook-1',
      webhookCallbackUrl: 'https://tenant.example/api/integrations/trello/webhook',
    })
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }))
    await disableStatusSyncFn({
      data: { integrationId: integration.id, integrationType: 'trello' },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    const [input, init] = vi.mocked(fetch).mock.calls[0]
    const url = new URL(String(input))
    expect(`${url.origin}${url.pathname}`).toBe('https://api.trello.com/1/webhooks/trello-hook-1')
    expect(url.searchParams.get('key')).toBe('trello-key')
    expect(url.searchParams.get('token')).toBe('trello-token')
    expect(init?.method).toBe('DELETE')
    const config = (
      await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) })
    )?.config
    expect(config).toEqual({ apiKey: 'trello-key', boardId: 'board-1' })
  })
  it('does not enable automatic registration without credentials', async () => {
    const integration = await seed('asana', '')
    await expect(
      enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'asana' } })
    ).rejects.toThrow('Reconnect')
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
    expect(fetch).not.toHaveBeenCalled()
  })
})
