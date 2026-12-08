/**
 * Each webhook change writes one audit row, after the change, naming the
 * teammate who made it. A row names the destination by host only and never
 * holds a signing secret. A refused change writes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  record: vi.fn(),
  createWebhook: vi.fn(),
  updateWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
  getWebhookById: vi.fn(),
  rotateWebhookSecret: vi.fn(),
  assertCanUpdate: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/domains/webhooks/webhook-event-access', () => ({
  assertCanSubscribeToEvents: vi.fn(),
  assertCanUpdateWebhookEvents: mocks.assertCanUpdate,
}))
vi.mock('@/lib/server/domains/webhooks/webhook.service', () => ({
  createWebhook: mocks.createWebhook,
  updateWebhook: mocks.updateWebhook,
  deleteWebhook: mocks.deleteWebhook,
  getWebhookById: mocks.getWebhookById,
  rotateWebhookSecret: mocks.rotateWebhookSecret,
}))

import {
  createWebhookFn,
  deleteWebhookFn,
  rotateWebhookSecretFn,
  updateWebhookFn,
} from '../webhooks'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: [],
}
const SIGNING_SECRET = 'whsec_SIGNING-SECRET-VALUE'
const URL_TOKEN = 'URL-PATH-TOKEN'
const webhook = {
  id: 'webhook_1',
  url: `https://hooks.acme.example/in/${URL_TOKEN}?key=${URL_TOKEN}`,
  events: ['post.created'],
  boardIds: null,
  status: 'active',
}

/** Everything handed to the audit log, as text, to search for a leaked value. */
const recorded = () => JSON.stringify(mocks.record.mock.calls)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.createWebhook.mockResolvedValue({ webhook, secret: SIGNING_SECRET })
  mocks.updateWebhook.mockResolvedValue({ ...webhook, status: 'disabled' })
  mocks.getWebhookById.mockResolvedValue(webhook)
  mocks.rotateWebhookSecret.mockResolvedValue({ webhook, secret: SIGNING_SECRET })
})

describe('webhook audit rows', () => {
  it('records a created webhook by host, without its path, query or secret', async () => {
    await createWebhookFn({ data: { url: webhook.url, events: ['post.created'] } })

    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'webhook.created',
      target: { type: 'webhook', id: 'webhook_1' },
      after: {
        urlHost: 'hooks.acme.example',
        events: ['post.created'],
        boardIds: null,
        status: 'active',
      },
    })
    expect(recorded()).not.toContain(SIGNING_SECRET)
    expect(recorded()).not.toContain(URL_TOKEN)
  })

  it('records an update with the fields that changed', async () => {
    await updateWebhookFn({ data: { webhookId: 'webhook_1', status: 'disabled' } })

    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'webhook.updated',
      target: { type: 'webhook', id: 'webhook_1' },
      after: expect.objectContaining({ urlHost: 'hooks.acme.example', status: 'disabled' }),
      metadata: { changed: ['status'] },
    })
    expect(recorded()).not.toContain(URL_TOKEN)
  })

  it('records a deleted webhook with what it pointed at', async () => {
    await deleteWebhookFn({ data: { webhookId: 'webhook_1' } })

    expect(mocks.deleteWebhook).toHaveBeenCalledWith('webhook_1')
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'webhook.deleted',
      target: { type: 'webhook', id: 'webhook_1' },
      before: expect.objectContaining({ urlHost: 'hooks.acme.example' }),
    })
    expect(recorded()).not.toContain(URL_TOKEN)
  })

  it('records a rotated secret without the secret', async () => {
    await rotateWebhookSecretFn({ data: { webhookId: 'webhook_1' } })

    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'webhook.secret_rotated',
      target: { type: 'webhook', id: 'webhook_1' },
    })
    expect(recorded()).not.toContain(SIGNING_SECRET)
  })

  it('records nothing for a change that did not happen', async () => {
    mocks.createWebhook.mockRejectedValue(new Error('limit reached'))
    mocks.updateWebhook.mockRejectedValue(new Error('not found'))
    mocks.deleteWebhook.mockRejectedValue(new Error('not found'))
    mocks.rotateWebhookSecret.mockRejectedValue(new Error('not found'))

    await expect(
      createWebhookFn({ data: { url: webhook.url, events: ['post.created'] } })
    ).rejects.toThrow('limit reached')
    await expect(
      updateWebhookFn({ data: { webhookId: 'webhook_1', status: 'disabled' } })
    ).rejects.toThrow('not found')
    await expect(deleteWebhookFn({ data: { webhookId: 'webhook_1' } })).rejects.toThrow('not found')
    await expect(rotateWebhookSecretFn({ data: { webhookId: 'webhook_1' } })).rejects.toThrow(
      'not found'
    )
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing for a caller without the permission', async () => {
    mocks.requireAuth.mockRejectedValue(new Error('Forbidden'))
    await expect(deleteWebhookFn({ data: { webhookId: 'webhook_1' } })).rejects.toThrow('Forbidden')
    expect(mocks.deleteWebhook).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
