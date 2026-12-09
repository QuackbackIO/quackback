/**
 * An @-mention in a note on a ticket's own thread, over real rows: the note
 * stores mention rows for the teammates who can see the ticket and raises the
 * same `conversation.note_mentioned` alert a conversation note does, naming
 * the ticket. The rows land before the ticket's note-added event, whose
 * watcher notice reads them to skip anyone the note mentioned.
 *
 * Editing the note syncs its mentions the same way: an added mention is
 * stored and alerted, a removed one is dropped.
 *
 * Real here: addTicketNote, the edit, the mention sync, the scope rule and the
 * rows.
 * Stood in for: realtime fan-out and the two event emitters, which are spied.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import type { PrincipalId, TicketId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))

const emitTicketNoteAdded = vi.hoisted(() => vi.fn())
vi.mock('../ticket.webhooks', () => ({
  emitTicketCreated: vi.fn().mockResolvedValue(undefined),
  emitTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
  emitTicketAssigned: vi.fn().mockResolvedValue(undefined),
  emitTicketReplied: vi.fn().mockResolvedValue(undefined),
  emitTicketNoteAdded,
  emitTicketExternalStatusChanged: vi.fn().mockResolvedValue(undefined),
}))

const dispatchMentioned = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/events/dispatch', async (original) => ({
  ...(await original<typeof import('@/lib/server/events/dispatch')>()),
  dispatchConversationNoteMentioned: dispatchMentioned,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversationMessageMentions, eq, PERMISSIONS } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { SCOPED_KEYS, seedPerson, seedTeam, seedTicket } from '@/lib/server/__tests__/scope-seed'
import { addTicketNote } from '../ticket-message.service'
import { editConversationMessage } from '../../conversation/conversation.edit'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: conversationMessageMentions.id })
      .from(conversationMessageMentions)
      .limit(0)
  },
})

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  dispatchMentioned.mockReset()
  emitTicketNoteAdded.mockReset().mockResolvedValue(undefined)
})
afterEach(fixture.rollback)
afterAll(fixture.close)

function mentionDoc(ids: PrincipalId[]) {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          ...ids.flatMap((id, i) => [
            ...(i > 0 ? [{ type: 'text', text: ' ' }] : []),
            { type: 'mention', attrs: { id, label: 'Teammate' } },
          ]),
          { type: 'text', text: ' can you check the invoice?' },
        ],
      },
    ],
  }
}

async function mentionRows(messageId: string) {
  const rows = await testDb
    .select({ principalId: conversationMessageMentions.principalId })
    .from(conversationMessageMentions)
    .where(eq(conversationMessageMentions.conversationMessageId, messageId as never))
  return rows.map((r) => r.principalId).sort()
}

describe('a mention in a ticket note', () => {
  it('stores the mention and alerts the teammates who can see the ticket, naming the ticket', async () => {
    const author = await seedPerson('author', 'admin')
    const onTeam = await seedPerson('on-team', 'member', { keys: SCOPED_KEYS })
    const elsewhere = await seedPerson('elsewhere', 'member', { keys: SCOPED_KEYS })
    const requester = await seedPerson('requester', 'user')
    const billing = await seedTeam('Billing', [onTeam.id])
    await seedTeam('Logistics', [elsewhere.id])
    const ticket = await seedTicket({ requester: requester.id, team: billing })
    const ticketId = ticket.id as TicketId
    const actor: Actor = {
      principalId: author.id,
      role: 'admin',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([PERMISSIONS.TICKET_VIEW_ALL, PERMISSIONS.TICKET_NOTE]),
    }

    // The note-added event must see the mention rows already written.
    let rowsWhenNoteAdded: string[] | null = null
    emitTicketNoteAdded.mockImplementation(async (_a: unknown, _t: unknown, m: { id: string }) => {
      rowsWhenNoteAdded = await mentionRows(m.id)
    })

    const { message } = await addTicketNote(actor, {
      ticketId,
      content: 'can you check the invoice?',
      contentJson: mentionDoc([onTeam.id, elsewhere.id, author.id]) as never,
    })

    // The teammate out of the ticket's scope is dropped; a self-mention keeps
    // its row (for the Mentions view) but is never alerted.
    const expected = [onTeam.id, author.id].sort()
    expect(await mentionRows(message.id)).toEqual(expected)
    expect(rowsWhenNoteAdded).toEqual(expected)

    expect(dispatchMentioned).toHaveBeenCalledTimes(1)
    const [actorArg, payload] = dispatchMentioned.mock.calls[0]
    expect(actorArg).toMatchObject({ principalId: author.id })
    expect(payload).toMatchObject({
      ticketId,
      conversationMessageId: message.id,
      mentionedPrincipalIds: [onTeam.id],
    })
    expect(payload.conversationId).toBeUndefined()
    // The preview reads the mention as its label, never as its markup.
    expect(payload.preview).toBe('@Teammate @Teammate @Teammate can you check the invoice?')
    expect(payload.preview).not.toContain('principal_')
  })

  it('a note without a mention stores and alerts nothing', async () => {
    const author = await seedPerson('author', 'admin')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })
    const actor: Actor = {
      principalId: author.id,
      role: 'admin',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([PERMISSIONS.TICKET_VIEW_ALL, PERMISSIONS.TICKET_NOTE]),
    }

    const { message } = await addTicketNote(actor, {
      ticketId: ticket.id as TicketId,
      content: 'Looked into it',
    })

    expect(await mentionRows(message.id)).toEqual([])
    expect(dispatchMentioned).not.toHaveBeenCalled()
    expect(emitTicketNoteAdded).toHaveBeenCalledTimes(1)
  })

  it('an edit that adds a mention stores it and alerts, and one that removes it drops the row', async () => {
    const author = await seedPerson('author', 'admin')
    const mate = await seedPerson('mate', 'member')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })
    const ticketId = ticket.id as TicketId
    const actor: Actor = {
      principalId: author.id,
      role: 'admin',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([PERMISSIONS.TICKET_VIEW_ALL, PERMISSIONS.TICKET_NOTE]),
    }
    const { message } = await addTicketNote(actor, {
      ticketId,
      content: 'can you check the invoice?',
      contentJson: mentionDoc([]) as never,
    })
    expect(dispatchMentioned).not.toHaveBeenCalled()

    await editConversationMessage(
      message.id,
      'can you check the invoice?',
      mentionDoc([mate.id]) as never,
      actor
    )
    expect(await mentionRows(message.id)).toEqual([mate.id])
    expect(dispatchMentioned).toHaveBeenCalledTimes(1)
    expect(dispatchMentioned.mock.calls[0][1]).toMatchObject({
      ticketId,
      conversationMessageId: message.id,
      mentionedPrincipalIds: [mate.id],
    })

    await editConversationMessage(
      message.id,
      'never mind, sorted',
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'never mind, sorted' }] }],
      } as never,
      actor
    )
    expect(await mentionRows(message.id)).toEqual([])
    expect(dispatchMentioned).toHaveBeenCalledTimes(1)
  })

  it('editing a note that predates mention rows stores the rows and alerts nobody again', async () => {
    const author = await seedPerson('author', 'admin')
    const mate = await seedPerson('mate', 'member')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })
    const actor: Actor = {
      principalId: author.id,
      role: 'admin',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([PERMISSIONS.TICKET_VIEW_ALL, PERMISSIONS.TICKET_NOTE]),
    }
    const { message } = await addTicketNote(actor, {
      ticketId: ticket.id as TicketId,
      content: 'can you check the invoice?',
      contentJson: mentionDoc([mate.id]) as never,
    })
    // A note written before ticket mentions were synced: the doc names the
    // teammate, but there is no row and the teammate was never alerted.
    await testDb
      .delete(conversationMessageMentions)
      .where(eq(conversationMessageMentions.conversationMessageId, message.id as never))
    dispatchMentioned.mockReset()

    await editConversationMessage(
      message.id,
      'can you check the invoice please?',
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'mention', attrs: { id: mate.id, label: 'Teammate' } },
              { type: 'text', text: ' can you check the invoice please?' },
            ],
          },
        ],
      } as never,
      actor
    )

    expect(await mentionRows(message.id)).toEqual([mate.id])
    expect(dispatchMentioned).not.toHaveBeenCalled()
  })
})
