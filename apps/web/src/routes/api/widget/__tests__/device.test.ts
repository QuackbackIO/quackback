/**
 * The route that ties a visitor's device id to a person. A browser that asks
 * not to be tracked is never tied to one, whatever the page's copy of the SDK
 * hands over.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/server/functions/widget-auth', () => ({
  getWidgetSession: vi.fn(async () => ({ principal: { id: 'principal_1' } })),
}))
vi.mock('@/lib/server/domains/analytics/device-link.service', () => ({
  linkDeviceToPrincipal: vi.fn(async () => undefined),
}))

import { linkDeviceToPrincipal } from '@/lib/server/domains/analytics/device-link.service'
import { Route } from '../device'

type Handler = (args: { request: Request }) => Promise<Response>
const POST = (Route.options as unknown as { server: { handlers: { POST: Handler } } }).server
  .handlers.POST

const link = (headers: Record<string, string> = {}) =>
  POST({
    request: new Request('https://app.example.com/api/widget/device', {
      method: 'POST',
      headers,
      body: JSON.stringify({ deviceId: 'device-1' }),
    }),
  })

beforeEach(() => vi.mocked(linkDeviceToPrincipal).mockClear())

describe('POST /api/widget/device', () => {
  it('links the device to the person using the widget', async () => {
    expect((await link()).status).toBe(204)
    expect(linkDeviceToPrincipal).toHaveBeenCalledWith('device-1', 'principal_1')
  })

  it.each(['dnt', 'sec-gpc'])('links nothing when the browser sends %s', async (header) => {
    expect((await link({ [header]: '1' })).status).toBe(204)
    expect(linkDeviceToPrincipal).not.toHaveBeenCalled()
  })
})
