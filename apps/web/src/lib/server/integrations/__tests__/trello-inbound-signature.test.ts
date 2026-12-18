/**
 * Trello signs each delivery with the app's API secret over the body plus the
 * callback URL given when the webhook was created. The handler verifies with the
 * platform credential and the stored callback URL, never the per-integration
 * random secret or the URL the request arrived on (which differs behind a proxy).
 */
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const integrationsFindFirst = vi.fn()
const getPlatformCredentials = vi.fn()
const queueInboundWebhook = vi.fn()

vi.mock('@/lib/server/db', () => ({
  db: {
    query: {
      integrations: { findFirst: (...a: unknown[]) => integrationsFindFirst(...a) },
    },
  },
  eq: vi.fn(),
  and: vi.fn(),
  integrations: {},
}))
vi.mock('@/lib/server/logger', () => ({
  logger: {
    child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  },
}))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  getPlatformCredentials: (...a: unknown[]) => getPlatformCredentials(...a),
}))
vi.mock('@/lib/server/integrations/webhook-registration', () => ({
  buildWebhookCallbackUrl: (type: string) =>
    `https://default.example/api/integrations/${type}/webhook`,
}))
vi.mock('../sync/inbound', () => ({
  queueInboundWebhook: (...a: unknown[]) => queueInboundWebhook(...a),
}))
vi.mock('../index', async () => {
  const { trelloInboundHandler } = await import('@/integrations/trello/server/inbound')
  return {
    getIntegration: (type: string) =>
      type === 'trello' ? { inbound: trelloInboundHandler } : null,
  }
})

import { handleInboundWebhook } from '../inbound-webhook-handler'

const APP_SECRET = 'trello-app-secret'
const WEBHOOK_SECRET = 'random-webhook-secret'
const CALLBACK = 'https://tenant.example/api/integrations/trello/webhook'
const INTERNAL = 'http://internal-host:3000/api/integrations/trello/webhook'
const body = JSON.stringify({ action: { type: 'updateCard' }, webhook: { id: 'hook-1' } })

function sign(key: string, payload: string, url: string): string {
  return createHmac('sha1', key)
    .update(payload + url)
    .digest('base64')
}

function deliver(signature: string, payload = body, url = INTERNAL): Promise<Response> {
  return handleInboundWebhook(
    new Request(url, {
      method: 'POST',
      headers: { 'x-trello-webhook': signature },
      body: payload,
    }),
    'trello'
  )
}

function active(config: Record<string, unknown>) {
  integrationsFindFirst.mockResolvedValue({
    id: 'integration-1',
    integrationType: 'trello',
    status: 'active',
    config,
    secrets: null,
    principalId: null,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getPlatformCredentials.mockResolvedValue({ clientId: 'key', clientSecret: APP_SECRET })
  queueInboundWebhook.mockResolvedValue(undefined)
  active({
    webhookSecret: WEBHOOK_SECRET,
    webhookCallbackUrl: CALLBACK,
    externalWebhookId: 'hook-1',
  })
})

describe('Trello inbound webhook verification', () => {
  it('accepts a delivery signed with the app secret over the registered callback URL', async () => {
    const res = await deliver(sign(APP_SECRET, body, CALLBACK))
    expect(res.status).toBe(200)
    expect(getPlatformCredentials).toHaveBeenCalledWith('trello')
    expect(queueInboundWebhook).toHaveBeenCalledTimes(1)
  })

  it('falls back to the workspace callback URL when none is stored', async () => {
    active({ webhookSecret: WEBHOOK_SECRET, externalWebhookId: 'hook-1' })
    const fallback = 'https://default.example/api/integrations/trello/webhook'
    expect((await deliver(sign(APP_SECRET, body, fallback))).status).toBe(200)
    expect((await deliver(sign(APP_SECRET, body, CALLBACK))).status).toBe(401)
  })

  it('rejects a delivery signed with the per-integration random secret', async () => {
    const res = await deliver(sign(WEBHOOK_SECRET, body, CALLBACK))
    expect(res.status).toBe(401)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })

  it('rejects a validly signed delivery when no webhook was ever registered', async () => {
    active({ webhookSecret: WEBHOOK_SECRET })
    const fallback = 'https://default.example/api/integrations/trello/webhook'
    const res = await deliver(sign(APP_SECRET, body, fallback))
    expect(res.status).toBe(401)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })

  it('rejects the right secret over the URL the request arrived on', async () => {
    const res = await deliver(sign(APP_SECRET, body, INTERNAL))
    expect(res.status).toBe(401)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })

  it('fails closed when the app secret is not configured', async () => {
    getPlatformCredentials.mockResolvedValue({ clientId: 'key', clientSecret: '' })
    expect((await deliver(sign('', body, CALLBACK))).status).toBe(401)
    getPlatformCredentials.mockResolvedValue(null)
    expect((await deliver(sign('', body, CALLBACK))).status).toBe(401)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })

  it('rejects a delivery for another workspace webhook signed with the shared app secret', async () => {
    const other = JSON.stringify({ action: { type: 'updateCard' }, webhook: { id: 'hook-2' } })
    const res = await deliver(sign(APP_SECRET, other, CALLBACK), other)
    expect(res.status).toBe(401)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })

  it('rejects missing and malformed signatures without throwing', async () => {
    expect((await deliver('')).status).toBe(401)
    expect((await deliver('x')).status).toBe(401)
    expect((await deliver(sign(APP_SECRET, body, CALLBACK).slice(0, -4))).status).toBe(401)
  })

  it('answers the creation-time HEAD check before any secret is stored', async () => {
    active({})
    const res = await handleInboundWebhook(new Request(CALLBACK, { method: 'HEAD' }), 'trello')
    expect(res.status).toBe(200)
    expect(queueInboundWebhook).not.toHaveBeenCalled()
  })
})
