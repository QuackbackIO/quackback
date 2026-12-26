import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockListTickets = vi.fn()
const mockGetTicketForActor = vi.fn()
const mockAssertVisible = vi.fn()
const mockListMessages = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...a: unknown[]) => mockAuth(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket.service', () => ({
  listTickets: (...a: unknown[]) => mockListTickets(...a),
  getTicketForActor: (...a: unknown[]) => mockGetTicketForActor(...a),
  assertTicketVisible: (...a: unknown[]) => mockAssertVisible(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket-message.service', () => ({
  listTicketMessages: (...a: unknown[]) => mockListMessages(...a),
}))

import { Route as ListRoute } from '../index'
import { Route as DetailRoute } from '../$ticketId'
import { Route as MessagesRoute } from '../$ticketId.messages'

type Handler = (a: { request: Request; params: Record<string, string> }) => Promise<Response>
const getHandler = (route: unknown): Handler =>
  (route as { options: { server: { handlers: { GET: Handler } } } }).options.server.handlers.GET

const TICKET_ID = 'ticket_01h455vb4pex5vsknk084sn02q'

const ticketDTO = {
  id: TICKET_ID,
  number: 42,
  reference: '#42',
  type: 'customer',
  title: 'Cannot log in',
  status: { id: 's1', name: 'In Progress', color: '#000', category: 'open' },
  stage: { slot: 'in_progress', label: 'In progress' },
  priority: 'high',
  requester: { principalId: 'principal_r', displayName: 'Ada', avatarUrl: null },
  assignee: { principalId: 'principal_a', displayName: 'Grace', teamId: null, teamName: null },
  company: { id: 'company_1', name: 'Acme' },
  firstResponseAt: null,
  dueAt: null,
  resolvedAt: null,
  createdAt: '2026-07-04T00:00:00.000Z',
  updatedAt: '2026-07-04T00:00:00.000Z',
  reopenedCount: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth.mockResolvedValue({ principalId: 'principal_key', role: 'admin' })
})

describe('GET /api/v1/tickets', () => {
  it('lists serialized tickets scoped to a service actor', async () => {
    mockListTickets.mockResolvedValue({ tickets: [ticketDTO], hasMore: false })
    const res = await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets?type=customer&limit=5'),
      params: {},
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.meta.pagination).toEqual({ cursor: null, hasMore: false })
    expect(body.data).toHaveLength(1)
    expect(body.data[0]).toMatchObject({
      id: TICKET_ID,
      reference: '#42',
      status: { name: 'In Progress', category: 'open' },
      stage: 'in_progress',
      requesterPrincipalId: 'principal_r',
      assigneePrincipalId: 'principal_a',
      companyId: 'company_1',
    })
    // gated on ticket.view; the filter + a service actor reach the domain
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.view' })
    const [filter, actor] = mockListTickets.mock.calls[0]
    expect(filter).toMatchObject({ type: 'customer', limit: 5 })
    expect(actor.principalType).toBe('service')
  })

  it('continues after a ticket id and reports the last ticket when more remain', async () => {
    const cursor = TICKET_ID.slice(0, -1) + 'r'
    mockListTickets.mockResolvedValue({ tickets: [ticketDTO], hasMore: true })
    const res = await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets?cursor=' + cursor),
      params: {},
    })
    expect((await res.json()).meta.pagination).toEqual({ cursor: TICKET_ID, hasMore: true })
    expect(mockListTickets.mock.calls[0][0].cursor).toBe(cursor)
  })

  it('rejects a cursor from a different resource', async () => {
    const res = await getHandler(ListRoute)({
      request: new Request(
        'https://x.test/api/v1/tickets?strictCursor=true&cursor=' +
          TICKET_ID.replace('ticket_', 'post_')
      ),
      params: {},
    })
    expect(res.status).toBe(400)
    expect(mockListTickets).not.toHaveBeenCalled()
  })

  it('passes the registry ticketTypeId filter through; a junk id is dropped (Phase 4)', async () => {
    mockListTickets.mockResolvedValue({ tickets: [], hasMore: false })
    const res = await getHandler(ListRoute)({
      request: new Request(
        'https://x.test/api/v1/tickets?ticketTypeId=ticket_type_01h455vb4pex5vsknk084sn02q'
      ),
      params: {},
    })
    expect(res.status).toBe(200)
    const [filter] = mockListTickets.mock.calls[0]
    expect(filter.ticketTypeId).toBe('ticket_type_01h455vb4pex5vsknk084sn02q')

    mockListTickets.mockClear()
    await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets?ticketTypeId=not-a-typeid'),
      params: {},
    })
    expect(mockListTickets.mock.calls[0][0].ticketTypeId).toBeUndefined()
  })

  it('passes a known due filter and the due sort through', async () => {
    mockListTickets.mockResolvedValue({ tickets: [], hasMore: false })
    for (const due of ['overdue', 'due_soon', 'none']) {
      mockListTickets.mockClear()
      const res = await getHandler(ListRoute)({
        request: new Request(`https://x.test/api/v1/tickets?due=${due}&sort=due`),
        params: {},
      })
      expect(res.status).toBe(200)
      expect(mockListTickets.mock.calls[0][0]).toMatchObject({ due, sort: 'due' })
    }
  })

  it('400s an unknown due filter without listing', async () => {
    const res = await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets?due=later'),
      params: {},
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('Invalid due filter')
    expect(mockListTickets).not.toHaveBeenCalled()
  })

  it('omits the due filter when absent and drops a junk sort to the default', async () => {
    mockListTickets.mockResolvedValue({ tickets: [], hasMore: false })
    const res = await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets?sort=sideways'),
      params: {},
    })
    expect(res.status).toBe(200)
    const [filter] = mockListTickets.mock.calls[0]
    expect(filter.due).toBeUndefined()
    expect(filter.sort).toBeUndefined()
  })

  it('propagates an auth failure as an error response', async () => {
    mockAuth.mockRejectedValue(Object.assign(new Error('nope'), { status: 401 }))
    const res = await getHandler(ListRoute)({
      request: new Request('https://x.test/api/v1/tickets'),
      params: {},
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(mockListTickets).not.toHaveBeenCalled()
  })
})

describe('GET /api/v1/tickets/:id', () => {
  it('returns the serialized ticket', async () => {
    mockGetTicketForActor.mockResolvedValue(ticketDTO)
    const res = await getHandler(DetailRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}`),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data).toMatchObject({ id: TICKET_ID, reference: '#42' })
  })

  it("carries the ticket's SLA, or null when none applies", async () => {
    const sla = {
      policyName: 'Standard',
      timeToResolveDueAt: '2026-07-05T00:00:00.000Z',
      resolvedAt: null,
      paused: false,
    }
    mockGetTicketForActor.mockResolvedValueOnce({ ...ticketDTO, sla })
    const withSla = await getHandler(DetailRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}`),
      params: { ticketId: TICKET_ID },
    })
    expect((await withSla.json()).data.sla).toEqual(sla)

    mockGetTicketForActor.mockResolvedValueOnce({ ...ticketDTO, sla: null })
    const withoutSla = await getHandler(DetailRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}`),
      params: { ticketId: TICKET_ID },
    })
    expect((await withoutSla.json()).data).toHaveProperty('sla', null)
  })

  it("checks the ticket against the key's own scope, and 404s one its creator cannot see", async () => {
    mockAuth.mockResolvedValue({
      principalId: 'principal_key',
      role: 'member',
      permissions: new Set(['ticket.view']),
      scopePrincipalId: 'principal_creator',
    })
    const { NotFoundError } = await import('@/lib/shared/errors')
    mockGetTicketForActor.mockRejectedValue(
      new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    )
    const res = await getHandler(DetailRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}`),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toEqual({ code: 'NOT_FOUND', message: 'Ticket not found' })
    expect(mockGetTicketForActor).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({ principalType: 'service', scopePrincipalId: 'principal_creator' })
    )
  })

  it('says the ticket was not found once, whatever id the domain names', async () => {
    const { NotFoundError } = await import('@/lib/shared/errors')
    mockGetTicketForActor.mockRejectedValue(
      new NotFoundError('TICKET_NOT_FOUND', `Ticket ${TICKET_ID} not found`)
    )
    const res = await getHandler(DetailRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}`),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(404)
    expect((await res.json()).error.message).toBe('Ticket not found')
  })

  it('rejects a malformed ticket id before hitting the domain', async () => {
    const res = await getHandler(DetailRoute)({
      request: new Request('https://x.test/api/v1/tickets/not-a-typeid'),
      params: { ticketId: 'not-a-typeid' },
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(mockGetTicketForActor).not.toHaveBeenCalled()
  })
})

describe('GET /api/v1/tickets/:id/messages', () => {
  it('excludes internal notes by default and derives the older-page cursor', async () => {
    mockAssertVisible.mockResolvedValue({ id: TICKET_ID })
    mockListMessages.mockResolvedValue({
      messages: [
        {
          id: 'm_old',
          ticketId: TICKET_ID,
          senderType: 'visitor',
          isInternal: false,
          author: null,
          content: 'first',
          createdAt: '2026-07-04T00:00:00.000Z',
        },
        {
          id: 'm_new',
          ticketId: TICKET_ID,
          senderType: 'agent',
          isInternal: false,
          author: { principalId: 'principal_a', displayName: 'Grace' },
          content: 'reply',
          createdAt: '2026-07-04T00:01:00.000Z',
        },
      ],
      hasMore: true,
    })
    const res = await getHandler(MessagesRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}/messages`),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(mockListMessages).toHaveBeenCalledWith(TICKET_ID, {
      before: undefined,
      strictCursor: false,
      includeInternal: false,
      preferAccountName: true,
    })
    expect(body.data.map((m: { id: string }) => m.id)).toEqual(['m_old', 'm_new'])
    // cursor for the next older page = the oldest (first) loaded message
    expect(body.meta.pagination).toEqual({ cursor: 'm_old', hasMore: true })
  })

  it('forwards a strict message cursor while keeping internal notes excluded', async () => {
    const before = TICKET_ID.replace('ticket_', 'conversation_msg_')
    mockAssertVisible.mockResolvedValue({ id: TICKET_ID })
    mockListMessages.mockResolvedValue({ messages: [], hasMore: false })
    const res = await getHandler(MessagesRoute)({
      request: new Request(
        `https://x.test/api/v1/tickets/${TICKET_ID}/messages?before=${before}&strictCursor=true`
      ),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockListMessages).toHaveBeenCalledWith(TICKET_ID, {
      before,
      strictCursor: true,
      includeInternal: false,
      preferAccountName: true,
    })
  })

  it('rejects a ticket ID as a strict message cursor before loading the thread', async () => {
    const res = await getHandler(MessagesRoute)({
      request: new Request(
        `https://x.test/api/v1/tickets/${TICKET_ID}/messages?before=${TICKET_ID}&strictCursor=true`
      ),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect(mockListMessages).not.toHaveBeenCalled()
  })

  it('opts into internal notes with includeInternal=true', async () => {
    mockAssertVisible.mockResolvedValue({ id: TICKET_ID })
    mockListMessages.mockResolvedValue({ messages: [], hasMore: false })
    await getHandler(MessagesRoute)({
      request: new Request(
        `https://x.test/api/v1/tickets/${TICKET_ID}/messages?includeInternal=true`
      ),
      params: { ticketId: TICKET_ID },
    })
    expect(mockListMessages).toHaveBeenCalledWith(TICKET_ID, {
      before: undefined,
      strictCursor: false,
      includeInternal: true,
      preferAccountName: true,
    })
  })
})
