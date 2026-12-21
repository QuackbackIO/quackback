import { beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { NotFoundError } from '@/lib/shared/errors'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as history } from '@/routes/api/v1/tickets/$ticketId.activity'
import { Route as links } from '@/routes/api/v1/tickets/$ticketId.provenance'
import { Route as mute } from '@/routes/api/v1/tickets/$ticketId.mute'
import { Route as participants } from '@/routes/api/v1/conversations/$conversationId.participants'
import { Route as remove } from '@/routes/api/v1/conversations/$conversationId.participants.remove'
import { Route as conversations } from '@/routes/api/v1/conversations/index'
import { Route as unread } from '@/routes/api/v1/conversations/$conversationId.unread'
import { Route as exportTicket } from '@/routes/api/v1/tickets/$ticketId.transcript'
import { Route as exportThread } from '@/routes/api/v1/conversations/$conversationId.transcript'

const service = vi.hoisted(() => ({
  ticket: vi.fn(),
  thread: vi.fn(),
  activity: vi.fn(),
  provenance: vi.fn(),
  visible: vi.fn(),
  status: vi.fn(),
  mute: vi.fn(),
  add: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  unread: vi.fn(),
  ticketTranscript: vi.fn(),
  conversationTranscript: vi.fn(),
}))
vi.mock('../../tickets/ticket.service', () => ({ assertTicketVisible: service.ticket }))
vi.mock('../../tickets/ticket-activity.service', () => ({ listTicketActivity: service.activity }))
vi.mock('../../tickets/ticket-conversation-link.service', () => ({
  resolveProvenanceConversationIds: service.provenance,
}))
vi.mock('../../conversation/conversation-visibility', () => ({
  assertConversationVisible: service.thread,
  visibleConversationIds: service.visible,
}))
vi.mock('../../conversation/conversation-participant.service', () => ({
  addConversationParticipantByEmail: service.add,
  removeConversationParticipant: service.remove,
  listConversationParticipants: service.list,
}))
vi.mock('../../conversation/conversation.service', () => ({
  markConversationUnreadFromMessage: service.unread,
}))
vi.mock('../../tickets/ticket-subscription.service', () => ({
  getTicketWatchStatus: service.status,
  muteTicket: service.mute,
}))
vi.mock('@/lib/server/messages/transcript', () => ({
  ticketTranscript: service.ticketTranscript,
  conversationTranscript: service.conversationTranscript,
}))

const ticketId = createId('ticket')
const conversationId = createId('conversation')
const key = personalContext(['read:chat'], P.TICKET_VIEW, P.CONVERSATION_VIEW)
const ticket = { params: { ticketId }, path: 'tickets/' + ticketId }
const conversation = { params: { conversationId }, path: 'conversations/' + conversationId }
const scoped = expect.objectContaining({
  principalId: key.principalId,
  scopePrincipalId: key.scopePrincipalId,
  apiKeyScopes: ['read:chat'],
})

describe('ticket and conversation handlers', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('only returns the audit header, even when related records are in the activity', async () => {
    const header = {
      id: 'audit',
      type: 'linked',
      actorViaApi: false,
      actorName: 'Agent',
      principalId: key.scopePrincipalId,
      createdAt: '2026-02-04',
    }
    service.activity.mockResolvedValue([
      { ...header, actorViaApi: null, payload: { notes: 'private' }, conversationId },
    ])
    const res = await requestAs(history, key, { ...ticket, path: ticket.path + '/activity' })
    expect(res.status).toBe(200)
    expect(service.ticket).toHaveBeenCalledWith(ticketId, scoped)
    expect(await res.json()).toEqual({ data: [header] })
  })

  it('checks the ticket before looking up its links, and limits links to visible conversations', async () => {
    const hidden = createId('conversation')
    const req = { ...ticket, path: ticket.path + '/provenance' }
    const ticketOnly = personalContext(['read:chat'], P.TICKET_VIEW)
    expect((await requestAs(links, ticketOnly, req)).status).toBe(403)
    expect(service.ticket).not.toHaveBeenCalled()
    service.ticket.mockRejectedValueOnce(new NotFoundError('TICKET_NOT_FOUND', 'Unavailable'))
    expect((await requestAs(links, key, req)).status).toBe(404)
    expect(service.provenance).not.toHaveBeenCalled()
    service.provenance.mockResolvedValue([hidden, conversationId])
    service.visible.mockResolvedValue(new Set([conversationId]))
    const res = await requestAs(links, key, req)
    expect(service.provenance).toHaveBeenCalledWith(ticketId)
    expect(service.visible).toHaveBeenCalledWith([hidden, conversationId], scoped)
    expect(await res.json()).toEqual({ data: [{ id: conversationId }] })
  })

  it('uses the account behind the key when muting and rejects an invalid duration', async () => {
    const req = {
      ...ticket,
      path: ticket.path + '/mute',
      method: 'POST',
      body: { days: 2 },
    } as const
    const owner = personalContext(['read:chat', 'write:account'], P.TICKET_VIEW)
    expect((await requestAs(mute, key, req)).status).toBe(403)
    for (const days of [0, 1.5, 31]) {
      expect((await requestAs(mute, owner, { ...req, body: { days } })).status).toBe(400)
    }
    expect(service.mute).not.toHaveBeenCalled()
    const before = Date.now()
    service.status.mockResolvedValueOnce({ watching: true })
    expect((await requestAs(mute, owner, req)).status).toBe(200)
    expect(service.mute).toHaveBeenCalledWith(owner.scopePrincipalId, ticketId, expect.any(Date))
    const until = service.mute.mock.calls[0]![2] as Date
    expect(until.getTime() - 2 * 86400000).toBeGreaterThanOrEqual(before)
    expect(until.getTime() - 2 * 86400000).toBeLessThanOrEqual(Date.now())
    service.status.mockResolvedValueOnce({ watching: false })
    expect((await requestAs(mute, owner, req)).status).toBe(400)
  })

  it('requires reply and view before adding a recipient to a visible conversation', async () => {
    const req = {
      ...conversation,
      path: conversation.path + '/participants',
      method: 'POST',
      body: { email: ' test@example.org ' },
    } as const
    for (const permission of [P.CONVERSATION_REPLY, P.CONVERSATION_VIEW]) {
      expect(
        (await requestAs(participants, personalContext(['write:chat'], permission), req)).status
      ).toBe(403)
    }
    const writer = personalContext(['write:chat'], P.CONVERSATION_VIEW, P.CONVERSATION_REPLY)
    service.thread.mockRejectedValueOnce(new NotFoundError('CONVERSATION_NOT_FOUND', 'Unavailable'))
    expect((await requestAs(participants, writer, req)).status).toBe(404)
    expect(service.add).not.toHaveBeenCalled()
    service.add.mockResolvedValue({ email: 'test@example.org' })
    expect((await requestAs(participants, writer, req)).status).toBe(200)
    expect(service.add).toHaveBeenCalledWith(
      conversationId,
      'test@example.org',
      expect.objectContaining({ scopePrincipalId: writer.scopePrincipalId })
    )
  })

  it('passes an unread anchor only when the agent can view, reply and change status', async () => {
    const messageId = createId('conversation_message')
    const req = {
      ...conversation,
      path: conversation.path + '/unread',
      method: 'POST',
      body: { messageId },
    } as const
    const permissions = [P.CONVERSATION_VIEW, P.CONVERSATION_SET_STATUS, P.CONVERSATION_REPLY]
    for (const absent of permissions) {
      expect(
        (
          await requestAs(
            unread,
            personalContext(['write:chat'], ...permissions.filter((p) => p !== absent)),
            req
          )
        ).status
      ).toBe(403)
    }
    const writer = personalContext(['write:chat'], ...permissions)
    expect(
      (await requestAs(unread, writer, { ...req, body: { messageId: ticketId } })).status
    ).toBe(400)
    expect(service.unread).not.toHaveBeenCalled()
    expect((await requestAs(unread, writer, req)).status).toBe(200)
    expect(service.unread).toHaveBeenCalledWith(
      conversationId,
      messageId,
      expect.objectContaining({ scopePrincipalId: writer.scopePrincipalId })
    )
  })

  it('checks permissions and visibility before listing or removing participants', async () => {
    const req = { ...conversation, path: conversation.path + '/participants' }
    const deletion = {
      ...req,
      method: 'POST',
      path: req.path + '/remove',
      body: { principalId: createId('principal') },
    } as const
    const writer = personalContext(['write:chat'], P.CONVERSATION_VIEW, P.CONVERSATION_REPLY)
    const noView = personalContext(['write:chat'], P.CONVERSATION_REPLY)
    const noReply = personalContext(['write:chat'], P.CONVERSATION_VIEW)
    expect((await requestAs(participants, noView, req)).status).toBe(403)
    for (const denied of [noView, noReply]) {
      expect((await requestAs(remove, denied, deletion)).status).toBe(403)
    }
    expect(service.thread).not.toHaveBeenCalled()
    service.thread.mockRejectedValueOnce(new NotFoundError('CONVERSATION_NOT_FOUND', 'Unavailable'))
    expect((await requestAs(participants, key, req)).status).toBe(404)
    service.thread.mockRejectedValueOnce(new NotFoundError('CONVERSATION_NOT_FOUND', 'Unavailable'))
    expect((await requestAs(remove, writer, deletion)).status).toBe(404)
    expect(service.list).not.toHaveBeenCalled()
    expect(service.remove).not.toHaveBeenCalled()
    service.list.mockResolvedValue([])
    expect((await requestAs(participants, key, req)).status).toBe(200)
    expect((await requestAs(remove, writer, deletion)).status).toBe(200)
    expect(service.remove).toHaveBeenCalledWith(
      conversationId,
      deletion.body.principalId,
      expect.objectContaining({ scopePrincipalId: writer.scopePrincipalId })
    )
  })

  it.each(['status', 'priority'])('rejects an unknown %s filter', async (field) => {
    const res = await requestAs(conversations, key, { path: 'conversations?' + field + '=bogus' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  for (const [name, route, input, id, reader] of [
    ['ticket', exportTicket, ticket, ticketId, service.ticketTranscript],
    ['conversation', exportThread, conversation, conversationId, service.conversationTranscript],
  ] as const) {
    it(
      name + ' exports exclude internal notes by default and validate the explicit opt-in',
      async () => {
        const path = input.path + '/transcript'
        expect(
          (await requestAs(route, personalContext(['read:chat']), { ...input, path })).status
        ).toBe(403)
        expect(reader).not.toHaveBeenCalled()
        reader.mockResolvedValue({ content: 'Transcript' })
        for (const suffix of ['', '?includeInternal=false', '?includeInternal=true']) {
          expect((await requestAs(route, key, { ...input, path: path + suffix })).status).toBe(200)
          expect(reader).toHaveBeenLastCalledWith(id, scoped, suffix === '?includeInternal=true')
        }
        expect(
          (await requestAs(route, key, { ...input, path: path + '?includeInternal=yes' })).status
        ).toBe(400)
        expect(reader).toHaveBeenCalledTimes(3)
      }
    )
  }
})
