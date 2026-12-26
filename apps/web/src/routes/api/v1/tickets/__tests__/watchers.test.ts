import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockListTickets = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...a: unknown[]) => mockAuth(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket.service', () => ({
  listTickets: (...a: unknown[]) => mockListTickets(...a),
}))

import { Route as ListRoute } from '../index'

type Handler = (a: { request: Request; params: Record<string, string> }) => Promise<Response>
const handler = (route: unknown, method: 'GET'): Handler =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers[
    method
  ]

const MATE_ID = 'principal_01h455vb4pex5vsknk084sn02q'

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth.mockResolvedValue({
    principalId: 'principal_key',
    role: 'admin',
    permissions: new Set(['ticket.view']),
  })
})

describe('GET /api/v1/tickets?watcherPrincipalId=', () => {
  it('passes the watcher filter through, and 400s a malformed id', async () => {
    mockListTickets.mockResolvedValue({ tickets: [], hasMore: false })
    const ok = await handler(
      ListRoute,
      'GET'
    )({
      request: new Request(`https://x.test/api/v1/tickets?watcherPrincipalId=${MATE_ID}`),
      params: {},
    })
    expect(ok.status).toBe(200)
    expect(mockListTickets.mock.calls[0][0]).toMatchObject({ watcherPrincipalId: MATE_ID })

    const bad = await handler(
      ListRoute,
      'GET'
    )({
      request: new Request('https://x.test/api/v1/tickets?watcherPrincipalId=nope'),
      params: {},
    })
    expect(bad.status).toBe(400)
  })
})
