import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ValidationError } from '@/lib/shared/errors'

const mockAuth = vi.fn()
const mockCreateTicket = vi.fn()
const mockSetStatus = vi.fn()
const mockAssign = vi.fn()
const mockSetPriority = vi.fn()
const mockSetTitle = vi.fn()
const mockSendMessage = vi.fn()
const mockAddNote = vi.fn()
const mockSetDueAt = vi.fn()

const mockAssertVisible = vi.fn(async (..._args: unknown[]) => ({}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...a: unknown[]) => mockAuth(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket.service', () => ({
  createTicket: (...a: unknown[]) => mockCreateTicket(...a),
  setTicketStatus: (...a: unknown[]) => mockSetStatus(...a),
  assignTicket: (...a: unknown[]) => mockAssign(...a),
  setTicketPriority: (...a: unknown[]) => mockSetPriority(...a),
  setTicketTitle: (...a: unknown[]) => mockSetTitle(...a),
  assertTicketVisible: (...a: unknown[]) => mockAssertVisible(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket-due.service', () => ({
  setTicketDueAt: (...a: unknown[]) => mockSetDueAt(...a),
}))
vi.mock('@/lib/server/domains/tickets/ticket-message.service', () => ({
  sendTicketMessage: (...a: unknown[]) => mockSendMessage(...a),
  addTicketNote: (...a: unknown[]) => mockAddNote(...a),
}))
// Markdown → sanitized doc derivation used by -validation's markdownToSanitizedJson.
vi.mock('@/lib/server/markdown-tiptap', () => ({
  markdownToTiptapJson: (md: string) => ({ doc: md }),
  noteMarkdownToTiptapJson: (md: string) => ({ doc: md }),
  contentJsonToMarkdown: (_json: unknown, content: string) => content,
}))
vi.mock('@/lib/server/sanitize-tiptap', () => ({
  sanitizeTiptapContent: (json: unknown) => json,
}))

import { Route as ListRoute } from '../index'
import { Route as ReplyRoute } from '../$ticketId.reply'
import { Route as NoteRoute } from '../$ticketId.note'
import { Route as StatusRoute } from '../$ticketId.status'
import { Route as AssignRoute } from '../$ticketId.assign'
import { Route as PriorityRoute } from '../$ticketId.priority'
import { Route as DueRoute } from '../$ticketId.due'
import { Route as TitleRoute } from '../$ticketId.title'

type Handler = (a: { request: Request; params: Record<string, string> }) => Promise<Response>
const post = (route: unknown): Handler =>
  (route as { options: { server: { handlers: { POST: Handler } } } }).options.server.handlers.POST

const TICKET_ID = 'ticket_01h455vb4pex5vsknk084sn02q'
const STATUS_ID = 'ticket_status_01h455vb4pex5vsknk084sn02q'
const PRINCIPAL_ID = 'principal_01h455vb4pex5vsknk084sn02q'

const ticketDTO = {
  id: TICKET_ID,
  number: 42,
  reference: '#42',
  type: 'customer',
  title: 'Cannot log in',
  status: { id: 's1', name: 'In Progress', color: '#000', category: 'open' },
  stage: { slot: 'in_progress', label: 'In progress' },
  priority: 'high',
  requester: { principalId: PRINCIPAL_ID, displayName: 'Ada', avatarUrl: null },
  assignee: { principalId: null, displayName: null, teamId: null, teamName: null },
  company: null,
  firstResponseAt: null,
  dueAt: null,
  resolvedAt: null,
  createdAt: '2026-07-04T00:00:00.000Z',
  updatedAt: '2026-07-04T00:00:00.000Z',
  reopenedCount: 0,
}

const messageDTO = {
  id: 'conversation_msg_01h455vb4pex5vsknk084sn02q',
  ticketId: TICKET_ID,
  senderType: 'agent',
  isInternal: false,
  author: { principalId: PRINCIPAL_ID, displayName: 'Grace' },
  contentJson: null,
  content: 'On it.',
  attachments: null,
  createdAt: '2026-07-04T00:01:00.000Z',
}

const jsonReq = (url: string, body: unknown, method = 'POST') =>
  new Request(url, { method, body: JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth.mockResolvedValue({
    principalId: 'principal_key',
    role: 'admin',
    principal: { displayName: 'Key', user: { email: 'k@x' } },
    apiKey: { id: 'api_key_1', scopes: null },
  })
})

describe('POST /api/v1/tickets (create)', () => {
  it('creates a ticket with a service actor and derives descriptionJson from markdown', async () => {
    mockCreateTicket.mockResolvedValue(ticketDTO)
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        type: 'customer',
        title: 'Cannot log in',
        description: 'Steps here',
      }),
      params: {},
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data).toMatchObject({ id: TICKET_ID, reference: '#42' })
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.create' })
    const [input, actor] = mockCreateTicket.mock.calls[0]
    expect(input).toMatchObject({
      type: 'customer',
      title: 'Cannot log in',
      description: 'Steps here',
    })
    // markdown → sanitized doc (mocked to { doc: md })
    expect(input.descriptionJson).toEqual({ doc: 'Steps here' })
    expect(actor.principalType).toBe('service')
  })

  // TKT-78: dueAt is the ticket's shared due date (not an SLA target, which
  // lives in sla_applied), passed through as a Date; only the camelCase wire
  // key is read, so a snake_case due_at never reaches the service.
  it('passes dueAt through as the shared due date and drops due_at (TKT-78)', async () => {
    mockCreateTicket.mockResolvedValue(ticketDTO)
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        type: 'customer',
        title: 'Due tomorrow',
        dueAt: '2030-01-01T00:00:00.000Z',
        due_at: '2031-01-01T00:00:00.000Z',
      }),
      params: {},
    })
    expect(res.status).toBe(201)
    const [input] = mockCreateTicket.mock.calls[0]
    expect(input).toMatchObject({ title: 'Due tomorrow' })
    expect(input.dueAt).toEqual(new Date('2030-01-01T00:00:00.000Z'))
    expect(input).not.toHaveProperty('due_at')
  })

  it('omits descriptionJson when no description is given', async () => {
    mockCreateTicket.mockResolvedValue(ticketDTO)
    await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', { type: 'customer', title: 'Hi' }),
      params: {},
    })
    expect(mockCreateTicket.mock.calls[0][0].descriptionJson).toBeUndefined()
  })

  it('400s an invalid body without calling the service', async () => {
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', { type: 'customer' }),
      params: {},
    })
    expect(res.status).toBe(400)
    expect(mockCreateTicket).not.toHaveBeenCalled()
  })

  it('400s a malformed requesterPrincipalId', async () => {
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        type: 'customer',
        title: 'x',
        requesterPrincipalId: 'not-a-typeid',
      }),
      params: {},
    })
    expect(res.status).toBe(400)
    expect(mockCreateTicket).not.toHaveBeenCalled()
  })

  it('accepts a registry ticketTypeId (Phase 4); 400s a malformed one', async () => {
    mockCreateTicket.mockResolvedValue(ticketDTO)
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        ticketTypeId: 'ticket_type_01h455vb4pex5vsknk084sn02q',
        title: 'Cannot log in',
      }),
      params: {},
    })
    expect(res.status).toBe(201)
    const [input] = mockCreateTicket.mock.calls[0]
    expect(input).toMatchObject({ ticketTypeId: 'ticket_type_01h455vb4pex5vsknk084sn02q' })
    // No bare category is required alongside a registry type.
    expect(input.type).toBeUndefined()

    mockCreateTicket.mockClear()
    const bad = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        ticketTypeId: 'not-a-typeid',
        title: 'x',
      }),
      params: {},
    })
    expect(bad.status).toBe(400)
    expect(mockCreateTicket).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets (create) with a due date', () => {
  it('passes dueAt to the service as a Date', async () => {
    mockCreateTicket.mockResolvedValue({ ...ticketDTO, dueAt: '2026-11-03T17:00:00.000Z' })
    const res = await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', {
        title: 'Cannot log in',
        dueAt: '2026-11-03T18:00:00+01:00',
      }),
      params: {},
    })
    expect(res.status).toBe(201)
    const [input] = mockCreateTicket.mock.calls[0]
    expect(input.dueAt).toBeInstanceOf(Date)
    expect(input.dueAt.toISOString()).toBe('2026-11-03T17:00:00.000Z')
    expect((await res.json()).data.dueAt).toBe('2026-11-03T17:00:00.000Z')
  })

  it('leaves dueAt unset when the body has none', async () => {
    mockCreateTicket.mockResolvedValue(ticketDTO)
    await post(ListRoute)({
      request: jsonReq('https://x.test/api/v1/tickets', { title: 'Cannot log in' }),
      params: {},
    })
    expect(mockCreateTicket.mock.calls[0][0].dueAt).toBeUndefined()
  })

  it('400s a date-only or malformed dueAt without calling the service', async () => {
    for (const dueAt of ['2026-11-03', 'next tuesday', 42]) {
      const res = await post(ListRoute)({
        request: jsonReq('https://x.test/api/v1/tickets', { title: 'x', dueAt }),
        params: {},
      })
      expect(res.status).toBe(400)
    }
    expect(mockCreateTicket).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets/:id/reply', () => {
  it('sends a customer-visible reply gated ticket.reply', async () => {
    mockSendMessage.mockResolvedValue({ message: messageDTO })
    const res = await post(ReplyRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/reply`, { content: 'On it.' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(201)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.reply' })
    const [actor, input] = mockSendMessage.mock.calls[0]
    expect(actor.principalType).toBe('service')
    expect(input).toMatchObject({ ticketId: TICKET_ID, content: 'On it.' })
    // Markdown is derived into a sanitized rich doc (D3), like the MCP tool.
    expect(input.contentJson).toEqual({ doc: 'On it.' })
  })

  it('400s an empty content body', async () => {
    const res = await post(ReplyRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/reply`, { content: '' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect(mockSendMessage).not.toHaveBeenCalled()
  })

  it('400s a malformed ticket id', async () => {
    const res = await post(ReplyRoute)({
      request: jsonReq('https://x.test/api/v1/tickets/nope/reply', { content: 'hi' }),
      params: { ticketId: 'nope' },
    })
    expect(res.status).toBe(400)
    expect(mockSendMessage).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets/:id/note', () => {
  it('adds an internal note gated ticket.note', async () => {
    mockAddNote.mockResolvedValue({ message: { ...messageDTO, isInternal: true } })
    const res = await post(NoteRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/note`, { content: 'note' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(201)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.note' })
    expect(mockAddNote.mock.calls[0][1]).toMatchObject({ ticketId: TICKET_ID, content: 'note' })
    expect(mockAddNote.mock.calls[0][1].contentJson).toEqual({ doc: 'note' })
  })
})

describe('POST /api/v1/tickets/:id/status', () => {
  it('sets status gated ticket.set_status', async () => {
    mockSetStatus.mockResolvedValue(ticketDTO)
    const res = await post(StatusRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/status`, {
        statusId: STATUS_ID,
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.set_status' })
    expect(mockSetStatus).toHaveBeenCalledWith(TICKET_ID, STATUS_ID, expect.anything())
  })

  it("answers the service's NotFound for a ticket outside the key creator's scope", async () => {
    const { NotFoundError } = await import('@/lib/shared/errors')
    mockSetStatus.mockRejectedValueOnce(new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found'))
    const res = await post(StatusRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/status`, {
        statusId: STATUS_ID,
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(404)
    expect(mockSetStatus).toHaveBeenCalledTimes(1)
  })

  it('400s a malformed statusId without calling the service', async () => {
    const res = await post(StatusRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/status`, { statusId: 'nope' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect(mockSetStatus).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets/:id/assign', () => {
  it('preserves the null-vs-absent distinction', async () => {
    mockAssign.mockResolvedValue(ticketDTO)
    // explicit null clears the agent side; team side absent
    await post(AssignRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/assign`, {
        assigneePrincipalId: null,
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.assign' })
    const [, input] = mockAssign.mock.calls[0]
    expect(input).toEqual({ assigneePrincipalId: null })
    expect('assigneeTeamId' in input).toBe(false)
  })

  it('parses a concrete assignee principal id', async () => {
    mockAssign.mockResolvedValue(ticketDTO)
    await post(AssignRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/assign`, {
        assigneePrincipalId: PRINCIPAL_ID,
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(mockAssign.mock.calls[0][1]).toEqual({ assigneePrincipalId: PRINCIPAL_ID })
  })

  it('refuses a non-teammate with the INVALID_ASSIGNEE code', async () => {
    mockAssign.mockRejectedValue(
      new ValidationError(
        'INVALID_ASSIGNEE',
        'Choose an active team member who can view assigned tickets'
      )
    )
    const res = await post(AssignRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/assign`, {
        assigneePrincipalId: PRINCIPAL_ID,
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: {
        code: 'INVALID_ASSIGNEE',
        message: 'Choose an active team member who can view assigned tickets',
      },
    })
  })
})

describe('POST /api/v1/tickets/:id/priority', () => {
  it('sets priority gated ticket.set_status', async () => {
    mockSetPriority.mockResolvedValue(ticketDTO)
    const res = await post(PriorityRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/priority`, { priority: 'high' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.set_status' })
    expect(mockSetPriority).toHaveBeenCalledWith(TICKET_ID, 'high', expect.anything())
  })

  it('400s an invalid priority', async () => {
    const res = await post(PriorityRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/priority`, { priority: 'nope' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect(mockSetPriority).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets/:id/due', () => {
  const dueReq = (body: unknown) => jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/due`, body)

  it('sets the due date gated ticket.set_status, as a Date with a service actor', async () => {
    mockSetDueAt.mockResolvedValue({ ...ticketDTO, dueAt: '2026-11-03T17:00:00.000Z' })
    const res = await post(DueRoute)({
      request: dueReq({ dueAt: '2026-11-03T17:00:00Z' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.set_status' })
    const [id, dueAt, actor] = mockSetDueAt.mock.calls[0]
    expect(id).toBe(TICKET_ID)
    expect(dueAt).toBeInstanceOf(Date)
    expect(dueAt.toISOString()).toBe('2026-11-03T17:00:00.000Z')
    expect(actor.principalType).toBe('service')
    expect((await res.json()).data).toMatchObject({
      id: TICKET_ID,
      dueAt: '2026-11-03T17:00:00.000Z',
    })
  })

  it('clears the due date with an explicit null', async () => {
    mockSetDueAt.mockResolvedValue(ticketDTO)
    const res = await post(DueRoute)({
      request: dueReq({ dueAt: null }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockSetDueAt).toHaveBeenCalledWith(TICKET_ID, null, expect.anything())
    expect((await res.json()).data.dueAt).toBeNull()
  })

  it('400s a body without the dueAt key, so a forgotten field never clears the date', async () => {
    const res = await post(DueRoute)({ request: dueReq({}), params: { ticketId: TICKET_ID } })
    expect(res.status).toBe(400)
    expect(mockSetDueAt).not.toHaveBeenCalled()
  })

  it('400s a malformed or date-only dueAt and a non-JSON body', async () => {
    for (const body of [{ dueAt: '2026-11-03' }, { dueAt: 'soon' }, { dueAt: 1 }]) {
      const res = await post(DueRoute)({ request: dueReq(body), params: { ticketId: TICKET_ID } })
      expect(res.status).toBe(400)
    }
    const junk = await post(DueRoute)({
      request: new Request(`https://x.test/api/v1/tickets/${TICKET_ID}/due`, {
        method: 'POST',
        body: 'not json',
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(junk.status).toBe(400)
    expect(mockSetDueAt).not.toHaveBeenCalled()
  })

  it('400s an out-of-window date the service rejects', async () => {
    mockSetDueAt.mockRejectedValue(
      new ValidationError('INVALID_DUE_DATE', 'Due date is too far in the future')
    )
    const res = await post(DueRoute)({
      request: dueReq({ dueAt: '2099-01-01T00:00:00Z' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error.message).toBe('Due date is too far in the future')
  })

  it('400s a malformed ticket id', async () => {
    const res = await post(DueRoute)({
      request: jsonReq('https://x.test/api/v1/tickets/nope/due', { dueAt: null }),
      params: { ticketId: 'nope' },
    })
    expect(res.status).toBe(400)
    expect(mockSetDueAt).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/tickets/:id/title', () => {
  it('renames gated ticket.set_status, passing the trimmed title', async () => {
    mockSetTitle.mockResolvedValue({ ...ticketDTO, title: 'Cannot log in with SSO' })
    const res = await post(TitleRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/title`, {
        title: '  Cannot log in with SSO ',
      }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(200)
    expect(mockAuth).toHaveBeenCalledWith(expect.anything(), { permission: 'ticket.set_status' })
    expect(mockSetTitle).toHaveBeenCalledWith(
      TICKET_ID,
      'Cannot log in with SSO',
      expect.anything()
    )
    const body = await res.json()
    expect(body.data.title).toBe('Cannot log in with SSO')
  })

  it("404s a ticket outside the key creator's scope without renaming it", async () => {
    const { NotFoundError } = await import('@/lib/shared/errors')
    mockAssertVisible.mockRejectedValueOnce(
      new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    )
    const res = await post(TitleRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/title`, { title: 'Renamed' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBe(404)
    expect(mockSetTitle).not.toHaveBeenCalled()
  })

  it.each([{ title: '' }, { title: '   ' }, { title: 'x'.repeat(301) }, {}])(
    '400s an invalid body %j',
    async (body) => {
      const res = await post(TitleRoute)({
        request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/title`, body),
        params: { ticketId: TICKET_ID },
      })
      expect(res.status).toBe(400)
      expect(mockSetTitle).not.toHaveBeenCalled()
    }
  )
})

describe('auth propagation', () => {
  it('propagates an auth failure without calling the service', async () => {
    mockAuth.mockRejectedValue(Object.assign(new Error('nope'), { status: 401 }))
    const res = await post(ReplyRoute)({
      request: jsonReq(`https://x.test/api/v1/tickets/${TICKET_ID}/reply`, { content: 'hi' }),
      params: { ticketId: TICKET_ID },
    })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(mockSendMessage).not.toHaveBeenCalled()
  })
})
