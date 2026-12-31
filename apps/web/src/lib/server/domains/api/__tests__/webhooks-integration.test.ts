/**
 * @vitest-environment node
 *
 * Webhook API Integration Tests
 *
 * These tests run against a live server and require:
 * 1. Dev server running: `bun run dev`
 * 2. Valid API key in database
 *
 * Run with: (cd apps/web && API_KEY=qb_xxx bun x vitest run src/lib/server/domains/api/__tests__/webhooks-integration.test.ts)
 *
 * To skip these tests (CI without server): SKIP_INTEGRATION=true bun run test
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  api,
  requireLiveApi,
  seededId,
  cleanupCreatedResources,
  SKIP_INTEGRATION,
} from './api-integration.helpers'

const createdIds: string[] = []

describe.skipIf(SKIP_INTEGRATION)('Webhook API Integration Tests', () => {
  beforeAll(async () => {
    requireLiveApi()
    // Provide a dedicated fixture even when running a single GET, PATCH or rotation.
    const { status, data } = await api('POST', '/webhooks', {
      url: 'https://example.invalid/fixture',
      events: ['post.created'],
    })
    expect(status).toBe(201)
    createdIds.push((data as { data: { id: string } }).data.id)
  })

  afterAll(async () => {
    await cleanupCreatedResources({ webhooks: createdIds })
  })

  describe('Webhook CRUD', () => {
    it('POST /webhooks creates a webhook and returns its secret only once', async () => {
      const { status, data } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/webhook',
        events: ['post.created'],
      })

      expect(status).toBe(201)
      const webhookData = (data as { data: { id: string; secret: string; url: string } }).data
      createdIds.push(webhookData.id)
      expect(webhookData.id).toMatch(/^webhook_/)
      expect(webhookData.secret).toMatch(/^whsec_/)
      expect(webhookData.url).toBe('https://example.invalid/webhook')

      const { status: getStatus, data: fetched } = await api('GET', `/webhooks/${webhookData.id}`)
      expect(getStatus).toBe(200)
      expect((fetched as { data: unknown }).data).not.toHaveProperty('secret')
    })

    it('POST /webhooks with all events', async () => {
      const { status, data } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/all-events',
        events: ['post.created', 'post.status_changed', 'comment.created'],
      })

      expect(status).toBe(201)
      const webhookData = (data as { data: { id: string; events: string[] } }).data
      createdIds.push(webhookData.id)
      expect(webhookData.events).toContain('post.created')
      expect(webhookData.events).toContain('post.status_changed')
      expect(webhookData.events).toContain('comment.created')
    })

    it('POST /webhooks with board filter', async () => {
      const boardId = await seededId('/boards')
      const { status, data } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/board-filter',
        events: ['post.created'],
        boardIds: [boardId],
      })

      expect(status).toBe(201)
      const webhookData = (data as { data: { id: string; boardIds: string[] | null } }).data
      createdIds.push(webhookData.id)
      expect(webhookData.boardIds).toContain(boardId)
    })

    it('PATCH /webhooks/:id updates webhook', async () => {
      const webhookId = createdIds[0]
      const { status, data } = await api('PATCH', `/webhooks/${webhookId}`, {
        url: 'https://example.invalid/updated-webhook',
      })

      expect(status).toBe(200)
      expect((data as { data: { url: string } }).data.url).toBe(
        'https://example.invalid/updated-webhook'
      )
    })

    it('PATCH /webhooks/:id can disable webhook', async () => {
      const webhookId = createdIds[0]
      const { status, data } = await api('PATCH', `/webhooks/${webhookId}`, {
        status: 'disabled',
      })

      expect(status).toBe(200)
      expect((data as { data: { status: string } }).data.status).toBe('disabled')

      // Re-enable for future tests
      const restored = await api('PATCH', `/webhooks/${webhookId}`, { status: 'active' })
      expect(restored.status).toBe(200)
      expect(restored.data).toMatchObject({ data: { status: 'active' } })
    })

    it('DELETE /webhooks/:id deletes webhook', async () => {
      // Create a webhook to delete
      const { status: created, data: createData } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/to-delete',
        events: ['post.created'],
      })
      expect(created).toBe(201)
      const webhookId = (createData as { data: { id: string } }).data.id

      createdIds.push(webhookId)
      const { status } = await api('DELETE', `/webhooks/${webhookId}`)
      expect(status).toBe(204)
      createdIds.pop()

      const { status: getStatus } = await api('GET', `/webhooks/${webhookId}`)
      expect(getStatus).toBe(404)
    })
  })

  describe('Webhook Validation', () => {
    it('rejects webhook without URL', async () => {
      const { status, data } = await api('POST', '/webhooks', {
        events: ['post.created'],
      })

      expect(status).toBe(400)
      expect((data as { error: { code: string } }).error.code).toBe('BAD_REQUEST')
    })

    it('rejects webhook without events', async () => {
      const { status, data } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/webhook',
      })

      expect(status).toBe(400)
      expect((data as { error: { code: string } }).error.code).toBe('BAD_REQUEST')
    })

    it('rejects webhook with empty events array', async () => {
      const { status } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/webhook',
        events: [],
      })

      expect(status).toBe(400)
    })

    it('rejects webhook with invalid event type', async () => {
      const { status } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/webhook',
        events: ['invalid.event'],
      })

      expect(status).toBe(400)
    })

    it('rejects webhook with invalid URL', async () => {
      const { status } = await api('POST', '/webhooks', {
        url: 'not-a-valid-url',
        events: ['post.created'],
      })

      expect(status).toBe(400)
    })

    it('rejects HTTP URL (HTTPS required)', async () => {
      const { status } = await api('POST', '/webhooks', {
        url: 'http://example.invalid/webhook',
        events: ['post.created'],
      })

      // API requires HTTPS
      expect(status).toBe(400)
    })

    it('rejects webhook with invalid boardId', async () => {
      const { status } = await api('POST', '/webhooks', {
        url: 'https://example.invalid/webhook',
        events: ['post.created'],
        boardIds: ['invalid-board-id'],
      })

      expect(status).toBe(400)
    })
  })

  describe('Webhook Secret', () => {
    it('POST /webhooks/:id/rotate rotates secret', async () => {
      const webhookId = createdIds[0]

      const { status, data } = await api('POST', `/webhooks/${webhookId}/rotate`)

      expect(status).toBe(200)
      const newSecret = (data as { data: { secret: string } }).data.secret
      expect(newSecret).toMatch(/^whsec_/)
    })
  })

  describe('Webhook Response Format', () => {
    it('GET /webhooks returns a list without secrets', async () => {
      const { status, data } = await api('GET', '/webhooks')
      expect(status).toBe(200)
      const webhooks = (data as { data: unknown[] }).data

      expect(webhooks).toBeInstanceOf(Array)
      expect(webhooks.length).toBeGreaterThan(0)
      const webhook = webhooks[0] as Record<string, unknown>
      expect(webhook).toHaveProperty('id')
      expect(webhook).toHaveProperty('url')
      expect(webhook).toHaveProperty('events')
      expect(webhook).toHaveProperty('status')
      expect(webhook).toHaveProperty('createdAt')
      // Secret should NOT be in list response
      expect(webhook).not.toHaveProperty('secret')
    })

    it('GET /webhooks/:id returns the requested webhook and ISO timestamps without secrets', async () => {
      const webhookId = createdIds[0]
      const { status, data } = await api('GET', `/webhooks/${webhookId}`)
      const webhook = (data as { data: Record<string, unknown> }).data

      expect(status).toBe(200)
      expect(webhook.id).toBe(webhookId)
      expect(webhook).toHaveProperty('url')
      expect(webhook).toHaveProperty('events')
      expect(webhook).toHaveProperty('boardIds')
      expect(webhook).toHaveProperty('status')
      expect(webhook).toHaveProperty('failureCount')
      expect(webhook).toHaveProperty('lastTriggeredAt')
      expect(webhook).toHaveProperty('createdAt')
      expect(webhook).toHaveProperty('updatedAt')
      // Secret should NOT be in get response
      expect(webhook).not.toHaveProperty('secret')
      expect(webhook.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    })
  })

  describe('TypeID Validation', () => {
    it('rejects malformed webhook TypeID in path', async () => {
      const { status } = await api('GET', '/webhooks/webhook_invalid123')
      expect(status).toBe(400)
    })

    it('rejects wrong prefix in webhook TypeID', async () => {
      // Using a post ID format where webhook ID is expected
      const { status } = await api('GET', '/webhooks/post_01kg7a1p2desk9rjpgfjkmxkaa')
      expect(status).toBe(400)
    })
  })

  describe('Error Handling', () => {
    it('returns error for non-existent webhook', async () => {
      const { createId } = await import('@quackback/ids')
      const fakeWebhookId = createId('webhook')
      const { status } = await api('GET', `/webhooks/${fakeWebhookId}`)

      expect(status).toBe(404)
    })

    it('returns proper error structure', async () => {
      const { status, data } = await api('POST', '/webhooks', {})
      expect(status).toBe(400)
      expect((data as { error: { code: string; message: string } }).error).toMatchObject({
        code: expect.any(String),
        message: expect.any(String),
      })
    })
  })
})
