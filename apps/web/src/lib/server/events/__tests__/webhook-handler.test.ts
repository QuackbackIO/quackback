/**
 * Webhook Handler Unit Tests
 *
 * Tests for webhook delivery logic including:
 * - HMAC signature generation
 * - SSRF protection (private IP blocking)
 * - Request timeout handling
 * - Secret handling (never carried in the job config; fetched at delivery time)
 * - Idempotency (duplicate-delivery skip, retryable-failure release)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import crypto from 'crypto'

const h = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  claim: vi.fn(async (..._args: unknown[]) => true),
  receipt: vi.fn(async (): Promise<{ outcome: string; ageMs: number } | undefined> => undefined),
  release: vi.fn(async () => undefined),
  complete: vi.fn(async () => undefined),
  fail: vi.fn(async () => undefined),
  recordStats: vi.fn(async () => undefined),
  findFirstWebhook: vi.fn(),
  decryptWebhookSecret: vi.fn(),
}))

const statsTx = vi.hoisted(() => ({
  update: () => ({ set: () => ({ where: h.recordStats }) }),
}))

// Mock the db import before importing the handler
// Spread the real db module so tables/operators stay current; override only what this suite drives.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    transaction: (write: (tx: typeof statsTx) => unknown) => write(statsTx),
    query: {
      webhooks: {
        findFirst: (...args: unknown[]) => h.findFirstWebhook(...args),
      },
    },
  },
  eq: vi.fn(),
  sql: vi.fn(),
}))

// Keep the real SsrfError/TimeoutError classes (instanceof drives retry
// classification); mock only the network call + the idempotency claim.
vi.mock('@/lib/server/content/ssrf-guard', async (orig) => {
  const actual = await orig<typeof import('@/lib/server/content/ssrf-guard')>()
  return { ...actual, safeFetch: (...a: unknown[]) => h.safeFetch(...a) }
})
vi.mock('../hook-idempotency', () => ({
  claimHookDelivery: (...args: unknown[]) => h.claim(...args),
  hookDeliveryReceipt: () => h.receipt(),
  releaseHookDelivery: () => h.release(),
  completeHookDelivery: () => h.complete(),
  failHookDelivery: () => h.fail(),
}))
vi.mock('@/lib/server/domains/webhooks/encryption', () => ({
  decryptWebhookSecret: (...args: unknown[]) => h.decryptWebhookSecret(...args),
}))

import { webhookHook, WebhookSendInFlight, WEBHOOK_CLAIM_STALE_MS } from '../handlers/webhook'
import { DEFAULT_LEASE_MS, JOB_DEFINITIONS } from '@/lib/server/jobs/definitions'
import { SsrfError, TimeoutError } from '@/lib/server/content/ssrf-guard'

/** The live-row shape the handler re-validates at delivery time. */
function deliverableRow(secret: string, overrides: Record<string, unknown> = {}) {
  return {
    secret,
    url: 'https://hooks.example.com/deliver',
    status: 'active',
    deletedAt: null,
    ...overrides,
  }
}

describe('Webhook Handler', () => {
  describe('HMAC Signature Generation', () => {
    it('generates correct HMAC-SHA256 signature', () => {
      const secret = 'test_secret_key'
      const timestamp = 1700000000
      const payload = JSON.stringify({ test: 'data' })

      const signaturePayload = `${timestamp}.${payload}`
      const expectedSignature = crypto
        .createHmac('sha256', secret)
        .update(signaturePayload)
        .digest('hex')

      expect(expectedSignature).toMatch(/^[a-f0-9]{64}$/)
    })

    it('produces different signatures for different secrets', () => {
      const timestamp = 1700000000
      const payload = JSON.stringify({ test: 'data' })

      const sig1 = crypto
        .createHmac('sha256', 'secret1')
        .update(`${timestamp}.${payload}`)
        .digest('hex')

      const sig2 = crypto
        .createHmac('sha256', 'secret2')
        .update(`${timestamp}.${payload}`)
        .digest('hex')

      expect(sig1).not.toBe(sig2)
    })

    it('produces different signatures for different payloads', () => {
      const secret = 'test_secret'
      const timestamp = 1700000000

      const sig1 = crypto.createHmac('sha256', secret).update(`${timestamp}.{"a":1}`).digest('hex')

      const sig2 = crypto.createHmac('sha256', secret).update(`${timestamp}.{"a":2}`).digest('hex')

      expect(sig1).not.toBe(sig2)
    })
  })

  // SSRF protection is now delegated to the central safeFetch guard (it validates
  // the host + pins the connection to the validated IP, closing the TOCTOU the
  // old per-handler dns pre-check left open). These exercise the real run() path.
  describe('SSRF-safe delivery via safeFetch', () => {
    const event = {
      id: 'evt_1',
      type: 'post.created',
      timestamp: '2026-01-01T00:00:00Z',
      actor: { type: 'user' },
      data: { post: { id: 'post_1' } },
    } as never
    const target = { url: 'https://hooks.example.com/deliver' }
    // The config a real job carries: only the identifier, never the secret
    // (see the "Secret handling" suite below for the dedicated coverage).
    const config = { webhookId: 'webhook_1' }
    const resp = (status: number): Response =>
      ({ ok: status >= 200 && status < 300, status }) as Response

    beforeEach(() => {
      vi.clearAllMocks()
      h.claim.mockResolvedValue(true)
      h.findFirstWebhook.mockResolvedValue(deliverableRow('encrypted:whsec_test'))
      h.decryptWebhookSecret.mockImplementation((ciphertext: string) =>
        ciphertext.replace(/^encrypted:/, '')
      )
    })

    it('delivers through safeFetch (POST + signed headers), succeeding on 2xx', async () => {
      h.safeFetch.mockResolvedValue(resp(200))
      const res = await webhookHook.run!(event, target, config)
      expect(res.success).toBe(true)

      const [url, init] = h.safeFetch.mock.calls[0]
      expect(url).toBe(target.url)
      expect(init.method).toBe('POST')
      expect(init.headers['X-Quackback-Event']).toBe('post.created')
      expect(init.headers['X-Quackback-Signature']).toMatch(/^sha256=/)
      expect(h.complete).toHaveBeenCalledOnce()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.fail).not.toHaveBeenCalled()
    })

    it('keeps a successful delivery when only the statistics update fails', async () => {
      h.safeFetch.mockResolvedValue(resp(200))
      h.recordStats.mockRejectedValueOnce(new Error('update rolled back'))

      const res = await webhookHook.run!(event, target, config, { jobId: 'stats-failed' })
      expect(res).toEqual({ success: true })
      expect(h.safeFetch).toHaveBeenCalledOnce()
      expect(h.complete).toHaveBeenCalledBefore(h.recordStats)
      expect(h.recordStats).toHaveBeenCalledOnce()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.fail).not.toHaveBeenCalled()
    })

    it('finishes without a second POST if saving the receipt fails after a 2xx', async () => {
      h.safeFetch.mockResolvedValue(resp(200))
      h.complete.mockRejectedValueOnce(
        Object.assign(new Error('write interrupted'), { code: 'ECONNRESET' })
      )

      const res = await webhookHook.run!(event, target, config, { jobId: 'interrupted' })
      // Success ends the job, so the queue neither retries nor loops on it.
      expect(res).toEqual({ success: true })
      expect(h.safeFetch).toHaveBeenCalledOnce()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.fail).not.toHaveBeenCalled()
    })

    it('keeps a retryable outcome if releasing the claim fails', async () => {
      h.safeFetch.mockResolvedValue(resp(503))
      h.release.mockRejectedValueOnce(new Error('connection lost'))
      expect(await webhookHook.run!(event, target, config, { jobId: 'j' })).toMatchObject({
        success: false,
        shouldRetry: true,
      })
    })

    it('fails permanently (no retry) when safeFetch blocks an SSRF target', async () => {
      h.safeFetch.mockRejectedValue(new SsrfError('ssrf-rejected'))
      expect(await webhookHook.run!(event, target, config)).toMatchObject({
        success: false,
        shouldRetry: false,
      })
      expect(h.fail).toHaveBeenCalledOnce()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.complete).not.toHaveBeenCalled()
    })

    it('retries on a timeout', async () => {
      h.safeFetch.mockRejectedValue(new TimeoutError(5000))
      expect(await webhookHook.run!(event, target, config)).toMatchObject({
        success: false,
        shouldRetry: true,
      })
      expect(h.release).toHaveBeenCalledOnce()
      expect(h.fail).not.toHaveBeenCalled()
      expect(h.complete).not.toHaveBeenCalled()
    })

    it('retries a 5xx but not a 4xx response', async () => {
      h.safeFetch.mockResolvedValue(resp(503))
      expect(await webhookHook.run!(event, target, config)).toMatchObject({ shouldRetry: true })
      expect(h.release).toHaveBeenCalledOnce()
      expect(h.fail).not.toHaveBeenCalled()

      vi.clearAllMocks()
      h.claim.mockResolvedValue(true)
      h.findFirstWebhook.mockResolvedValue(deliverableRow('encrypted:whsec_test'))
      h.decryptWebhookSecret.mockImplementation((ciphertext: string) =>
        ciphertext.replace(/^encrypted:/, '')
      )

      h.safeFetch.mockResolvedValue(resp(400))
      expect(await webhookHook.run!(event, target, config)).toMatchObject({ shouldRetry: false })
      expect(h.fail).toHaveBeenCalledOnce()
      expect(h.release).not.toHaveBeenCalled()
    })

    it('keeps a confirmed receipt even if the endpoint has gone away', async () => {
      h.receipt.mockResolvedValueOnce({ outcome: 'completed', ageMs: 0 })
      const res = await webhookHook.run!(event, target, config, { jobId: 'confirmed' })
      expect(h.claim).not.toHaveBeenCalled()
      expect(res).toEqual({ success: true })
      expect(h.safeFetch).not.toHaveBeenCalled()
      expect(h.findFirstWebhook).not.toHaveBeenCalled()
      expect(h.complete).not.toHaveBeenCalled()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.fail).not.toHaveBeenCalled()
    })

    it('claims the send only after preparing it, with a lease-aligned stale window', async () => {
      h.safeFetch.mockResolvedValue(resp(200))
      await webhookHook.run!(event, target, config, { jobId: 'job' })
      expect(h.claim).toHaveBeenCalledWith('job', 'webhook', WEBHOOK_CLAIM_STALE_MS)
      expect(h.claim.mock.invocationCallOrder[0]).toBeGreaterThan(
        h.findFirstWebhook.mock.invocationCallOrder[0]
      )
      expect(h.claim.mock.invocationCallOrder[0]).toBeLessThan(
        h.safeFetch.mock.invocationCallOrder[0]
      )
    })

    it('resends an event whose earlier send was interrupted (stale claim reclaimed)', async () => {
      // The pre-check sees the crashed attempt's claim; the claim SQL takes it over.
      h.receipt.mockResolvedValueOnce({ outcome: 'processing', ageMs: 2 * WEBHOOK_CLAIM_STALE_MS })
      h.safeFetch.mockResolvedValue(resp(200))
      expect(await webhookHook.run!(event, target, config, { jobId: 'crashed' })).toEqual({
        success: true,
      })
      expect(h.safeFetch).toHaveBeenCalledOnce()
      expect(h.complete).toHaveBeenCalledOnce()
    })

    it('retries after the stale window when another attempt holds a recent claim', async () => {
      h.receipt.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
        outcome: 'processing',
        ageMs: 10_000,
      })
      h.claim.mockResolvedValueOnce(false)
      const err = await webhookHook.run!(event, target, config, { jobId: 'young' }).catch((e) => e)
      expect(err).toBeInstanceOf(WebhookSendInFlight)
      expect((err as WebhookSendInFlight).retryAfterMs).toBe(
        WEBHOOK_CLAIM_STALE_MS - 10_000 + 1_000
      )
      expect(h.safeFetch).not.toHaveBeenCalled()
      expect(h.release).not.toHaveBeenCalled()
    })

    it('takes over any earlier claim on the final attempt rather than drop the event', async () => {
      h.safeFetch.mockResolvedValue(resp(200))
      await webhookHook.run!(event, target, config, { jobId: 'last', finalAttempt: true })
      expect(h.claim).toHaveBeenCalledWith('last', 'webhook', 0)
      expect(h.safeFetch).toHaveBeenCalledOnce()
    })

    it('retries when the other attempt released its claim (the 503 race)', async () => {
      // Lost the claim, then the other worker got a 503 and deleted its row.
      h.receipt.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      h.claim.mockResolvedValueOnce(false)
      expect(await webhookHook.run!(event, target, config, { jobId: 'race' })).toMatchObject({
        success: false,
        shouldRetry: true,
      })
      expect(h.safeFetch).not.toHaveBeenCalled()
    })

    it('reports success when the other attempt confirmed the send', async () => {
      h.receipt.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
        outcome: 'completed',
        ageMs: 0,
      })
      h.claim.mockResolvedValueOnce(false)
      expect(await webhookHook.run!(event, target, config, { jobId: 'race' })).toEqual({
        success: true,
      })
      expect(h.safeFetch).not.toHaveBeenCalled()
    })

    it('aligns the stale window with the events queue lease', () => {
      const events = JOB_DEFINITIONS.find((d) => d.name === 'events')
      expect(WEBHOOK_CLAIM_STALE_MS).toBe(events?.leaseMs ?? DEFAULT_LEASE_MS)
    })

    it('preserves a terminal failure without another request', async () => {
      h.receipt.mockResolvedValueOnce({ outcome: 'failed', ageMs: 0 })
      const result = await webhookHook.run!(event, target, config, { jobId: 'failed' })
      expect(result).toMatchObject({ success: false, shouldRetry: false })
      expect(h.safeFetch).not.toHaveBeenCalled()
      expect(h.claim).not.toHaveBeenCalled()
    })

    // Delivery-time re-validation: a webhook disabled or soft-deleted between
    // enqueue and delivery (or between retries) must NOT fire.
    it.each([
      ['disabled', { status: 'disabled' }],
      ['soft-deleted', { deletedAt: new Date() }],
    ])(
      'fails permanently without POSTing when the webhook is %s at delivery time',
      async (_, ov) => {
        h.findFirstWebhook.mockResolvedValue(deliverableRow('encrypted:whsec_test', ov))
        expect(await webhookHook.run!(event, target, config)).toMatchObject({
          success: false,
          shouldRetry: false,
        })
        expect(h.safeFetch).not.toHaveBeenCalled()
        expect(h.claim).not.toHaveBeenCalled()
      }
    )

    it('delivers to the CURRENT row url, superseding the queued target url', async () => {
      h.findFirstWebhook.mockResolvedValue(
        deliverableRow('encrypted:whsec_test', { url: 'https://moved.example.com/hook' })
      )
      h.safeFetch.mockResolvedValue(resp(200))
      await webhookHook.run!(event, target, config)
      expect(h.safeFetch.mock.calls[0][0]).toBe('https://moved.example.com/hook')
    })
  })

  describe('Secret handling', () => {
    const event = {
      id: 'evt_1',
      type: 'post.created',
      timestamp: '2026-01-01T00:00:00Z',
      actor: { type: 'user' },
      data: { post: { id: 'post_1' } },
    } as never
    const target = { url: 'https://hooks.example.com/deliver' }
    const config = { webhookId: 'webhook_1' }

    beforeEach(() => {
      vi.clearAllMocks()
      h.claim.mockResolvedValue(true)
    })

    it('never reads a secret off the job config -- it is fetched and decrypted at delivery time', async () => {
      expect(config).not.toHaveProperty('secret')

      h.findFirstWebhook.mockResolvedValue(deliverableRow('encrypted:whsec_live'))
      h.decryptWebhookSecret.mockImplementation((ciphertext: string) =>
        ciphertext.replace(/^encrypted:/, '')
      )
      h.safeFetch.mockResolvedValue({ ok: true, status: 200 } as Response)

      const res = await webhookHook.run!(event, target, config)
      expect(res.success).toBe(true)

      // Looked up by the webhookId carried in the job, decrypted exactly once.
      expect(h.findFirstWebhook).toHaveBeenCalledOnce()
      expect(h.decryptWebhookSecret).toHaveBeenCalledWith('encrypted:whsec_live')

      // The signature on the wire is derived from the fetched-and-decrypted
      // secret, not anything present in the job's config.
      const [, init] = h.safeFetch.mock.calls[0]
      const body = init.body as string
      const timestamp = init.headers['X-Quackback-Timestamp'] as string
      const expectedSignature = crypto
        .createHmac('sha256', 'whsec_live')
        .update(`${timestamp}.${body}`)
        .digest('hex')
      expect(init.headers['X-Quackback-Signature']).toBe(`sha256=${expectedSignature}`)
    })

    it('fails permanently when the webhook row is gone (deleted after enqueue)', async () => {
      h.findFirstWebhook.mockResolvedValue(undefined)
      const res = await webhookHook.run!(event, target, config)
      expect(res).toMatchObject({ success: false, shouldRetry: false })
      expect(h.claim).not.toHaveBeenCalled()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.safeFetch).not.toHaveBeenCalled()
    })

    it('retries without claiming a send when the secret lookup throws', async () => {
      h.findFirstWebhook.mockRejectedValue(new Error('connection reset'))
      const res = await webhookHook.run!(event, target, config)
      expect(res).toMatchObject({ success: false, shouldRetry: true })
      expect(h.claim).not.toHaveBeenCalled()
      expect(h.release).not.toHaveBeenCalled()
      expect(h.fail).not.toHaveBeenCalled()
      expect(h.safeFetch).not.toHaveBeenCalled()
    })
  })

  describe('Webhook Payload Structure', () => {
    it('builds correct event payload structure', () => {
      const event = {
        id: 'test-event-id',
        type: 'post.created',
        timestamp: '2024-01-01T00:00:00Z',
        data: {
          post: {
            id: 'post_123',
            title: 'Test Post',
            content: 'Test content',
            boardId: 'board_456',
            boardSlug: 'feature-requests',
          },
        },
      }

      const payload = JSON.stringify({
        id: `evt_${crypto.randomUUID().replace(/-/g, '')}`,
        type: event.type,
        createdAt: event.timestamp,
        data: event.data,
      })

      const parsed = JSON.parse(payload)
      expect(parsed.id).toMatch(/^evt_[a-f0-9]{32}$/)
      expect(parsed.type).toBe('post.created')
      expect(parsed.createdAt).toBe('2024-01-01T00:00:00Z')
      expect(parsed.data.post.title).toBe('Test Post')
    })
  })

  describe('Signature Verification (Consumer Side)', () => {
    it('verifies signature correctly', () => {
      const secret = 'whsec_test_secret'
      const payload = JSON.stringify({ type: 'post.created', data: {} })
      const timestamp = Math.floor(Date.now() / 1000)

      // Generate signature (producer side)
      const signaturePayload = `${timestamp}.${payload}`
      const signature = crypto.createHmac('sha256', secret).update(signaturePayload).digest('hex')

      // Verify signature (consumer side)
      const expectedSignature = crypto
        .createHmac('sha256', secret)
        .update(signaturePayload)
        .digest('hex')

      expect(signature).toBe(expectedSignature)
    })

    it('rejects tampered payload', () => {
      const secret = 'whsec_test_secret'
      const originalPayload = JSON.stringify({ type: 'post.created', amount: 100 })
      const tamperedPayload = JSON.stringify({ type: 'post.created', amount: 1000000 })
      const timestamp = Math.floor(Date.now() / 1000)

      // Signature for original payload
      const signature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${originalPayload}`)
        .digest('hex')

      // Verify against tampered payload fails
      const expectedSignature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${tamperedPayload}`)
        .digest('hex')

      expect(signature).not.toBe(expectedSignature)
    })

    it('rejects old timestamps (replay attack protection)', () => {
      const currentTime = Math.floor(Date.now() / 1000)
      const oldTimestamp = currentTime - 600 // 10 minutes ago
      const TOLERANCE_SECONDS = 300 // 5 minutes

      const isTimestampValid = Math.abs(currentTime - oldTimestamp) <= TOLERANCE_SECONDS
      expect(isTimestampValid).toBe(false)
    })
  })
})
