/**
 * The two routes that write in a customer's name: their own permission, and
 * nothing in the body can name the author.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'

const spies = vi.hoisted(() => ({
  withApiKeyAuth: vi.fn(),
  sendRelayedVisitorMessage: vi.fn(),
  sendRelayedRequesterMessage: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth: spies.withApiKeyAuth }))
vi.mock('@/lib/server/domains/conversation/relayed-visitor-message', () => ({
  sendRelayedVisitorMessage: spies.sendRelayedVisitorMessage,
}))
vi.mock('@/lib/server/domains/tickets/relayed-requester-message', () => ({
  sendRelayedRequesterMessage: spies.sendRelayedRequesterMessage,
}))

import { Route as conversationRoute } from '../$conversationId.visitor-messages'
import { Route as ticketRoute } from '../../tickets/$ticketId.requester-messages'
import { ForbiddenError } from '@/lib/shared/errors'

type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>
const post = (route: unknown) =>
  (route as { options: { server: { handlers: { POST: Handler } } } }).options.server.handlers.POST

const keyPrincipal = createId('principal')
const apiKeyId = createId('api_key')
const conversationId = createId('conversation')
const ticketId = createId('ticket')

const request = (body: unknown) =>
  new Request('http://test.local/api', { method: 'POST', body: JSON.stringify(body) })

const message = {
  id: createId('conversation_message'),
  conversationId,
  ticketId: null,
  senderType: 'visitor',
  content: 'Hello',
  attachments: [],
  author: null,
  isInternal: false,
  createdAt: new Date().toISOString(),
}

const routes = [
  {
    name: 'visitor-messages',
    route: conversationRoute,
    params: { conversationId } as Record<string, string>,
    service: spies.sendRelayedVisitorMessage,
    field: 'visitorPrincipalId',
    expected: 'expectedVisitorPrincipalId',
  },
  {
    name: 'requester-messages',
    route: ticketRoute,
    params: { ticketId } as Record<string, string>,
    service: spies.sendRelayedRequesterMessage,
    field: 'requesterPrincipalId',
    expected: 'expectedRequesterPrincipalId',
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  spies.withApiKeyAuth.mockResolvedValue({
    apiKey: { id: apiKeyId, scopes: ['write:chat'] },
    principalId: keyPrincipal,
    role: 'admin',
    permissions: new Set(),
  })
})

describe.each(routes)('POST $name', ({ route, params, service, field, expected }) => {
  beforeEach(() => service.mockResolvedValue(message))

  it('asks for conversation.send_on_behalf and names the relaying key', async () => {
    const customer = createId('principal')
    const response = await post(route)({
      request: request({ content: 'Hello', [field]: customer, principalId: keyPrincipal }),
      params,
    })

    expect(response.status).toBe(201)
    expect(spies.withApiKeyAuth).toHaveBeenCalledWith(expect.any(Request), {
      permission: PERMISSIONS.CONVERSATION_SEND_ON_BEHALF,
    })
    const [actor, input, relay] = service.mock.calls[0]!
    expect(actor.principalType).toBe('service')
    expect(input).toMatchObject({ content: 'Hello', [expected]: customer })
    expect(input).not.toHaveProperty('principalId')
    expect(relay).toEqual({ apiKeyId, principalId: keyPrincipal })
  })

  it('sends nothing without the permission', async () => {
    spies.withApiKeyAuth.mockRejectedValue(new ForbiddenError('FORBIDDEN', 'no'))
    const response = await post(route)({ request: request({ content: 'Hello' }), params })
    expect(response.status).toBe(403)
    expect(service).not.toHaveBeenCalled()
  })

  it('takes files by id only', async () => {
    const response = await post(route)({
      request: request({ content: 'Hello', attachments: [{ url: 'https://x.test/a.png' }] }),
      params,
    })
    expect(response.status).toBe(400)
    expect(service).not.toHaveBeenCalled()
  })
})
