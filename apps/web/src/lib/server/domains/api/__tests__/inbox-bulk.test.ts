import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { ticketBatch, conversationBatch } from '../inbox-bulk-contract'
import { updateManyConversations, updateManyTickets } from '../inbox-bulk'
const calls = vi.hoisted(() => ({ bulkUpdateTickets: vi.fn(), updateConversations: vi.fn() }))
vi.mock('../../tickets/ticket.service', () => calls)
vi.mock('../../../messages/conversation-bulk', () => calls)

const ticket = createId('ticket'),
  conversation = createId('conversation')
const conversationIds = [conversation]
const assign = { type: 'assign' as const, assignTo: 'me' }
const ticketIds = [ticket]
const ok = { succeeded: [], failed: [] }
beforeEach(() => {
  vi.resetAllMocks()
  calls.bulkUpdateTickets.mockResolvedValue(ok)
  calls.updateConversations.mockResolvedValue(ok)
})
describe('bulk inbox actions', () => {
  it('uses the person who delegated the key for assignment to me', async () => {
    const auth = personalContext(
      ['write:chat'],
      P.TICKET_VIEW,
      P.TICKET_ASSIGN,
      P.CONVERSATION_VIEW,
      P.CONVERSATION_ASSIGN,
      P.CONVERSATION_REPLY
    )
    await updateManyTickets(auth, { ticketIds, action: assign })
    expect(calls.bulkUpdateTickets).toHaveBeenCalledExactlyOnceWith(
      ticketIds,
      { type: 'assign', assignTo: auth.scopePrincipalId },
      expect.objectContaining({ principalId: auth.principalId })
    )
    await updateManyConversations(auth, { conversationIds, action: assign })
    expect(calls.updateConversations).toHaveBeenCalledExactlyOnceWith(
      { conversationIds, action: assign },
      expect.objectContaining({ scopePrincipalId: auth.scopePrincipalId }),
      expect.objectContaining({ principalId: auth.principalId, filingId: auth.scopePrincipalId })
    )
    const workspace = {
      ...auth,
      scopePrincipalId: undefined,
      apiKey: { ...auth.apiKey, kind: 'workspace' as const },
    }
    await expect(updateManyTickets(workspace, { ticketIds, action: assign })).rejects.toMatchObject(
      { code: 'INVALID_ASSIGNEE' }
    )
    await expect(
      updateManyConversations(workspace, { conversationIds, action: assign })
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
    expect(calls.bulkUpdateTickets).toHaveBeenCalledOnce()
    expect(calls.updateConversations).toHaveBeenCalledOnce()
    await updateManyTickets(workspace, { ticketIds, action: { type: 'assign', assignTo: null } })
    expect(calls.bulkUpdateTickets).toHaveBeenLastCalledWith(
      ticketIds,
      { type: 'assign', assignTo: null },
      expect.anything()
    )
  })
  it('requires view, action and reply rights for assignments and the key scope for every write', async () => {
    const rights = [P.CONVERSATION_VIEW, P.CONVERSATION_ASSIGN, P.CONVERSATION_REPLY]
    const input = { conversationIds, action: assign }
    for (const missing of rights) {
      const auth = personalContext(['write:chat'], ...rights.filter((p) => p !== missing))
      await expect(updateManyConversations(auth, input)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    await expect(
      updateManyConversations(personalContext(['read:chat'], ...rights), input)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(calls.updateConversations).not.toHaveBeenCalled()
  })
  it('allows adding an existing tag without granting reply access', async () => {
    const action = { type: 'tag' as const, tagId: createId('conversation_tag') }
    const auth = personalContext(['write:chat'], P.CONVERSATION_VIEW, P.CONVERSATION_SET_TAGS)
    expect(await updateManyConversations(auth, { conversationIds, action })).toMatchObject({
      complete: true,
    })
    expect(calls.updateConversations).toHaveBeenCalledOnce()
  })
  it('returns a stable partial receipt without forwarding row errors', async () => {
    const auth = personalContext(
      ['write:chat'],
      P.TICKET_VIEW,
      P.TICKET_SET_STATUS,
      P.CONVERSATION_VIEW,
      P.CONVERSATION_REPLY
    )
    const failedTicket = createId('ticket'),
      failedConversation = createId('conversation')
    calls.bulkUpdateTickets.mockResolvedValue({
      succeeded: [ticket],
      failed: [{ id: failedTicket, error: 'internal detail' }],
    })
    expect(
      await updateManyTickets(auth, {
        ticketIds: [ticket, failedTicket],
        action: { type: 'priority', priority: 'high' },
      })
    ).toEqual({
      complete: false,
      succeeded: [ticket],
      failed: [{ id: failedTicket, code: 'CHECK_RECORD' }],
    })
    calls.updateConversations.mockResolvedValue({
      succeeded: [conversation],
      failed: [{ id: failedConversation, error: 'delivery detail' }],
    })
    expect(
      await updateManyConversations(auth, {
        conversationIds: [conversation, failedConversation],
        action: { type: 'macro', macroId: createId('macro') },
      })
    ).toEqual({
      complete: false,
      succeeded: [conversation],
      failed: [{ id: failedConversation, code: 'CHECK_REPLY' }],
    })
  })
  it('rejects repeated IDs and IDs for the wrong resource before a batch starts', () => {
    for (const ids of [[ticket, ticket], [conversation], []])
      expect(ticketBatch.safeParse({ ticketIds: ids, action: assign }).success).toBe(false)
    for (const ids of [[conversation, conversation], [ticket], []])
      expect(conversationBatch.safeParse({ conversationIds: ids, action: assign }).success).toBe(
        false
      )
    for (const action of [
      { type: 'macro', macroId: ticket },
      { type: 'assign', assignTo: ticket },
      { type: 'assign_team', teamId: ticket },
      { type: 'tag', tagId: ticket },
    ])
      expect(conversationBatch.safeParse({ conversationIds, action }).success).toBe(false)
    expect(
      ticketBatch.safeParse({ ticketIds, action: { type: 'set_status', statusId: ticket } }).success
    ).toBe(false)
  })
})
