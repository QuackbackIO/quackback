/**
 * GET /api/v1/status/monitor-ips: the published egress addresses probes leave
 * from. Public (no API key) and cacheable, so anyone can allow them through a
 * firewall before setting up a monitor.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

const withApiKeyAuth = vi.fn()
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => withApiKeyAuth(...args),
}))

import { Route } from '../monitor-ips'

type Handler = (ctx: { request: Request }) => Promise<Response>
const { GET } = (Route as unknown as { options: { server: { handlers: { GET: Handler } } } })
  .options.server.handlers

const saved = process.env.QUACKBACK_MONITOR_EGRESS_IPS

afterEach(() => {
  if (saved === undefined) delete process.env.QUACKBACK_MONITOR_EGRESS_IPS
  else process.env.QUACKBACK_MONITOR_EGRESS_IPS = saved
})

const call = () =>
  GET({ request: new Request('https://acme.example.com/api/v1/status/monitor-ips') })

describe('GET /api/v1/status/monitor-ips', () => {
  it('returns the configured addresses without an API key, cacheable', async () => {
    process.env.QUACKBACK_MONITOR_EGRESS_IPS = '203.0.113.7, 2001:db8::7, junk'
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ips: ['203.0.113.7', '2001:db8::7'] } })
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(withApiKeyAuth).not.toHaveBeenCalled()
  })

  it('returns an empty list when none are configured', async () => {
    delete process.env.QUACKBACK_MONITOR_EGRESS_IPS
    const response = await call()
    expect(await response.json()).toEqual({ data: { ips: [] } })
  })
})
