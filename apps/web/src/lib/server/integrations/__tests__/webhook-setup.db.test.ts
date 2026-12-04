import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-review-key-32-characters-only',
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = { validator: () => builder, handler: (handler: unknown) => handler }
    return builder
  },
}))
vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: vi.fn(async () => ({})) }))
import { createHmac } from 'node:crypto'
import { integrations, integrationSyncOperations, eq } from '@/lib/server/db'
import { encryptSecrets } from '../encryption'
import { enableStatusSyncFn, disableStatusSyncFn } from '@/lib/server/functions/status-sync'
import { handleInboundWebhook } from '../inbound-webhook-handler'
import * as registration from '../webhook-registration'

const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('webhook setup through the shared provider contract', () => {
  beforeEach(async () => {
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
  it('reports a Trello duplicate it cannot find as an existing webhook', async () => {
    const integration = await seed('trello', 'trello-token', {
      apiKey: 'trello-key',
      boardId: 'board-1',
    })
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      init?.method === 'POST'
        ? new Response('A webhook with that callback, model, and token already exists', {
            status: 400,
          })
        : Response.json([{ id: 'other-board', idModel: 'board-2', callbackURL: 'x' }])
    )
    await expect(
      enableStatusSyncFn({ data: { integrationId: integration.id, integrationType: 'trello' } })
    ).rejects.toMatchObject({ code: 'STATUS_SYNC_WEBHOOK_EXISTS' })
    expect(
      (await testDb.query.integrations.findFirst({ where: eq(integrations.id, integration.id) }))
        ?.config
    ).not.toHaveProperty('statusSyncEnabled')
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
