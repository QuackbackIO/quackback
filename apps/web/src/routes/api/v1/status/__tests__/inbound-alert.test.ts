/**
 * The inbound alert route: the token in the path is the only credential,
 * the body is read up to the cap from the stream (never trusting
 * Content-Length), and each outcome maps to a status a sender can act on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

const accept = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/status/status.inbound-alert', () => ({
  acceptInboundAlert: (...a: unknown[]) => accept(...a),
}))
const withApiKeyAuth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth }))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({ getClientIp: () => '203.0.113.7' }))

import { Route } from '../inbound/$token'

type Handler = (ctx: { request: Request; params: { token: string } }) => Promise<Response>
const handlers = (
  Route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
).options.server.handlers

const TOKEN = 'b'.repeat(64)
const call = (body: BodyInit, headers: Record<string, string> = {}) =>
  handlers.POST({
    request: new Request(`https://acme.example.com/api/v1/status/inbound/${TOKEN}`, {
      method: 'POST',
      body,
      headers,
    }),
    params: { token: TOKEN },
  })

type Request0 = {
  token: string
  readBody: (max: number) => Promise<Uint8Array | null>
  header: (name: string) => string | null
}

beforeEach(() => vi.clearAllMocks())

describe('/api/v1/status/inbound/:token', () => {
  it('records an alert with no API key, handing over the body and headers', async () => {
    let seen: { body: Uint8Array | null; signature: string | null } | null = null
    accept.mockImplementation(async (req: Request0) => {
      seen = { body: await req.readBody(1024), signature: req.header('X-Signature') }
      return { kind: 'accepted', verdict: 'down', duplicate: false }
    })
    const res = await call('{"status":"down"}', { 'X-Signature': 'sha256=abc' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ accepted: true, state: 'down', duplicate: false })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(new TextDecoder().decode(seen!.body!)).toBe('{"status":"down"}')
    expect(seen!.signature).toBe('sha256=abc')
    expect(accept.mock.calls[0][0].token).toBe(TOKEN)
    // The sender's address, for the limit on guessed tokens.
    expect(accept.mock.calls[0][0].clientIp).toBe('203.0.113.7')
    expect(withApiKeyAuth).not.toHaveBeenCalled()
  })

  it('stops reading a body past the cap', async () => {
    let read: Uint8Array | null | undefined
    accept.mockImplementation(async (req: Request0) => {
      read = await req.readBody(16)
      return { kind: 'too_large' }
    })
    const res = await call('x'.repeat(17))
    expect(read).toBeNull()
    expect(res.status).toBe(413)
  })

  it.each([
    ['ignored', 202],
    ['invalid', 400],
    ['unauthorized', 401],
    ['unknown', 404],
    ['too_large', 413],
    ['throttled', 429],
  ])('answers %s with %i', async (kind, status) => {
    accept.mockResolvedValue({ kind })
    const res = await call('{}')
    expect(res.status).toBe(status)
    if (kind === 'throttled') expect(res.headers.get('retry-after')).toBe('5')
  })

  it('answers 503 when the alert cannot be recorded, so the sender retries', async () => {
    accept.mockRejectedValue(new Error('database unavailable'))
    expect((await call('{}')).status).toBe(503)
  })
})
