/**
 * The heartbeat ping route: the token in the path is the only credential,
 * every method answers with an empty body, and the outcome maps to a status
 * a cron job's HTTP client can act on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

const accept = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/status/status.heartbeat', () => ({
  acceptHeartbeatPing: (...a: unknown[]) => accept(...a),
}))
const withApiKeyAuth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth }))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({ getClientIp: () => '203.0.113.7' }))

import { Route } from '../heartbeat/$token'

type Handler = (ctx: { request: Request; params: { token: string } }) => Promise<Response>
const handlers = (
  Route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
).options.server.handlers

const TOKEN = 'a'.repeat(64)
const call = (method: string) =>
  handlers[method]({
    request: new Request(`https://acme.example.com/api/v1/status/heartbeat/${TOKEN}`, { method }),
    params: { token: TOKEN },
  })

beforeEach(() => vi.clearAllMocks())

describe('/api/v1/status/heartbeat/:token', () => {
  it.each(['GET', 'POST', 'HEAD'])('%s records a ping with no API key and no body', async (m) => {
    accept.mockResolvedValue('accepted')
    const res = await call(m)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(accept).toHaveBeenCalledWith(TOKEN, expect.any(Date), '203.0.113.7')
    expect(withApiKeyAuth).not.toHaveBeenCalled()
  })

  it('answers a throttled ping as accepted', async () => {
    accept.mockResolvedValue('throttled')
    expect((await call('GET')).status).toBe(200)
  })

  it('answers a sender out of guesses with 429 and when to try again', async () => {
    accept.mockResolvedValue('limited')
    const res = await call('GET')
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('5')
  })

  it('answers an unknown or malformed token with 404', async () => {
    accept.mockResolvedValue('unknown')
    const res = await call('POST')
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('')
  })

  it('answers 503 when the ping cannot be stored, so the sender can retry', async () => {
    accept.mockRejectedValue(new Error('database unavailable'))
    expect((await call('GET')).status).toBe(503)
  })
})
