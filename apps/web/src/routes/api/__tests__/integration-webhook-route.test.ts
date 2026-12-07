// @vitest-environment node
/**
 * The inbound webhook route answers HEAD through the inbound handler, so
 * providers that check the callback URL with HEAD before creating a webhook
 * (Trello) get the handler's answer rather than an unhandled method.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handleInboundWebhook = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (opts: unknown) => ({ path, options: opts }),
}))
vi.mock('@/lib/server/integrations/inbound-webhook-handler', () => ({
  handleInboundWebhook: (...a: unknown[]) => handleInboundWebhook(...a),
}))

import { Route } from '../integrations/$type/webhook'

type Handler = (args: { request: Request; params: { type: string } }) => Promise<Response>
const handlers = (
  Route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
).options.server.handlers

beforeEach(() => {
  handleInboundWebhook.mockReset()
  handleInboundWebhook.mockImplementation(
    async (request: Request, type: string) =>
      new Response(null, { status: request.method === 'HEAD' && type === 'trello' ? 200 : 405 })
  )
})

describe('/api/integrations/$type/webhook', () => {
  it('answers HEAD /api/integrations/trello/webhook with 200', async () => {
    const request = new Request('https://tenant.example/api/integrations/trello/webhook', {
      method: 'HEAD',
    })
    expect(handlers.HEAD).toBeTypeOf('function')
    const res = await handlers.HEAD({ request, params: { type: 'trello' } })
    expect(res.status).toBe(200)
    expect(handleInboundWebhook).toHaveBeenCalledWith(request, 'trello')
  })

  it('does not serve GET', () => {
    expect(handlers.GET).toBeUndefined()
  })
})
