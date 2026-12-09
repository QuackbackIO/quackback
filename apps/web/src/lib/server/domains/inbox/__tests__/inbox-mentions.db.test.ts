/**
 * The inbox Mentions view over real rows: one list of the conversations and
 * tickets whose internal notes @-mention the viewer, newest mention first,
 * keyset-paged across both kinds.
 *
 * Real here: addTicketNote and its mention sync, listInboxItems with both
 * branches, the access predicates and the cursor.
 * Stood in for: realtime fan-out, the event emitters a note raises, and the
 * workspace stage wording on ticket rows.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import type { ConversationId, PrincipalId, TicketId } from '@quackback/ids'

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

vi.mock('../../tickets/ticket.webhooks', () => ({
  emitTicketCreated: vi.fn().mockResolvedValue(undefined),
  emitTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
  emitTicketAssigned: vi.fn().mockResolvedValue(undefined),
  emitTicketReplied: vi.fn().mockResolvedValue(undefined),
  emitTicketNoteAdded: vi.fn().mockResolvedValue(undefined),
  emitTicketExternalStatusChanged: vi.fn().mockResolvedValue(undefined),
}))

// The workspace's stage wording only labels the ticket rows.
vi.mock('@/lib/server/domains/settings/settings.tickets', () => ({
  getStageLabels: async () => ({ received: 'Received', resolved: 'Resolved' }),
}))

vi.mock('@/lib/server/events/dispatch', async (original) => ({
  ...(await original<typeof import('@/lib/server/events/dispatch')>()),
  dispatchConversationNoteMentioned: vi.fn(),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessageMentions,
  conversationMessages,
  conversations,
  ticketConversations,
  tickets,
  eq,
} from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'
import {
  SCOPED_KEYS,
  seedConversation,
  seedPerson,
  seedTeam,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import { addTicketNote } from '../../tickets/ticket-message.service'
import { listInboxItems } from '../inbox.query'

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
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)

function actorFor(principalId: PrincipalId, keys: readonly PermissionKey[]): Actor {
  return {
    principalId,
    role: 'member',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set<PermissionKey>(keys),
  }
}

const SEE_ALL = [PERMISSIONS.CONVERSATION_VIEW_ALL, PERMISSIONS.TICKET_VIEW_ALL]

/** An internal note on a conversation or a ticket thread, written at `at`,
 *  that mentions `principalId`. */
async function seedMentionNote(
  thread: { conversationId: ConversationId } | { ticketId: TicketId },
  principalId: PrincipalId,
  at: Date,
  opts: { deleted?: boolean } = {}
) {
  const [note] = await testDb
    .insert(conversationMessages)
    .values({
      ...thread,
      senderType: 'agent',
      content: 'a note',
      isInternal: true,
      createdAt: at,
      deletedAt: opts.deleted ? at : null,
    })
    .returning({ id: conversationMessages.id })
  await testDb.insert(conversationMessageMentions).values({
    conversationMessageId: note.id,
    principalId,
  })
}

/** A conversation whose last customer message is at `lastMessageAt`. */
async function conversationAt(lastMessageAt: Date): Promise<ConversationId> {
  const { conversation } = await seedConversation({})
  await testDb
    .update(conversations)
    .set({ lastMessageAt })
    .where(eq(conversations.id, conversation.id))
  return conversation.id as ConversationId
}

/** A standalone ticket last updated at `updatedAt`. */
async function ticketAt(
  requester: PrincipalId,
  updatedAt: Date,
  opts: { team?: Awaited<ReturnType<typeof seedTeam>> } = {}
): Promise<TicketId> {
  const ticket = await seedTicket({ requester, type: 'back_office', team: opts.team ?? null })
  await testDb.update(tickets).set({ updatedAt }).where(eq(tickets.id, ticket.id))
  return ticket.id as TicketId
}

function idOf(item: InboxItemDTO): string {
  return item.kind === 'conversation' ? item.conversation.id : item.ticket.id
}

/** Every page of the Mentions view at this page size, concatenated. */
async function allPages(actor: Actor, viewer: PrincipalId, limit: number) {
  const ids: string[] = []
  let cursor: string | undefined
  for (let guard = 0; guard < 20; guard++) {
    const page = await listInboxItems(actor, {
      facet: 'all',
      mentionedPrincipalId: viewer,
      limit,
      cursor,
    })
    expect(page.items.length).toBeLessThanOrEqual(limit)
    ids.push(...page.items.map(idOf))
    if (!page.cursor) return ids
    cursor = page.cursor
  }
  throw new Error('the Mentions view never ran out of pages')
}

describe('the inbox Mentions view', () => {
  it('lists a ticket whose note mentions the teammate, as a ticket, beside conversations', async () => {
    const author = await seedPerson('author', 'admin')
    const viewer = await seedPerson('viewer', 'member')
    const requester = await seedPerson('requester', 'user')
    const ticket = await seedTicket({ requester: requester.id })
    const conversationId = await conversationAt(minutesAgo(30))
    await seedMentionNote({ conversationId }, viewer.id, minutesAgo(20))
    // Busier threads that mention no one stay out of the view.
    await conversationAt(minutesAgo(1))
    await ticketAt(requester.id, minutesAgo(1))

    await addTicketNote(
      actorFor(author.id, [PERMISSIONS.TICKET_VIEW_ALL, PERMISSIONS.TICKET_NOTE]),
      {
        ticketId: ticket.id as TicketId,
        content: 'can you check the invoice?',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'mention', attrs: { id: viewer.id, label: 'Viewer' } },
                { type: 'text', text: ' can you check the invoice?' },
              ],
            },
          ],
        } as never,
      }
    )

    const page = await listInboxItems(actorFor(viewer.id, SEE_ALL), {
      facet: 'all',
      mentionedPrincipalId: viewer.id,
    })
    // The note just written is the newest mention, so the ticket leads.
    expect(page.items.map((i) => [i.kind, idOf(i)])).toEqual([
      ['ticket', ticket.id],
      ['conversation', conversationId],
    ])
    expect(page.cursor).toBeNull()
  })

  it('leaves out a ticket the teammate cannot open, and a conversation listed only through it', async () => {
    const viewer = await seedPerson('viewer', 'member', { keys: SCOPED_KEYS })
    const other = await seedPerson('other', 'member')
    const requester = await seedPerson('requester', 'user')
    const mine = await seedTeam('Billing', [viewer.id])
    const theirs = await seedTeam('Logistics', [other.id])

    const visibleTicket = await ticketAt(requester.id, minutesAgo(50), { team: mine })
    const hiddenTicket = await ticketAt(requester.id, minutesAgo(50), { team: theirs })
    await seedMentionNote({ ticketId: visibleTicket }, viewer.id, minutesAgo(10))
    // Stored before the teammate lost access to it.
    await seedMentionNote({ ticketId: hiddenTicket }, viewer.id, minutesAgo(5))

    // A conversation the teammate can see, paired with a ticket they cannot:
    // a mention on that ticket's note must not list the conversation.
    const { conversation } = await seedConversation({ assignee: viewer.id })
    const pairedHidden = await seedTicket({ requester: requester.id, team: theirs })
    await testDb.insert(ticketConversations).values({
      ticketId: pairedHidden.id,
      conversationId: conversation.id,
      ticketType: 'customer',
    })
    await seedMentionNote({ ticketId: pairedHidden.id as TicketId }, viewer.id, minutesAgo(3))

    const page = await listInboxItems(actorFor(viewer.id, SCOPED_KEYS), {
      facet: 'all',
      mentionedPrincipalId: viewer.id,
    })
    expect(page.items.map(idOf)).toEqual([visibleTicket])
  })

  it('orders both kinds by latest mention and pages through them without repeats or gaps', async () => {
    const viewer = await seedPerson('viewer', 'member')
    const someoneElse = await seedPerson('someone-else', 'member')
    const requester = await seedPerson('requester', 'user')

    // Activity order is the reverse of mention order, so a list that fell back
    // to last activity would come out backwards.
    const c1 = await conversationAt(minutesAgo(100))
    const c2 = await conversationAt(minutesAgo(1))
    const c3 = await conversationAt(minutesAgo(2))
    const t1 = await ticketAt(requester.id, minutesAgo(90))
    const t2 = await ticketAt(requester.id, minutesAgo(3))

    await seedMentionNote({ conversationId: c1 }, viewer.id, minutesAgo(10))
    await seedMentionNote({ ticketId: t1 }, viewer.id, minutesAgo(20))
    // Mentioned twice: listed once, at the later mention.
    await seedMentionNote({ conversationId: c2 }, viewer.id, minutesAgo(70))
    await seedMentionNote({ conversationId: c2 }, viewer.id, minutesAgo(30))
    await seedMentionNote({ ticketId: t2 }, viewer.id, minutesAgo(40))
    await seedMentionNote({ conversationId: c3 }, viewer.id, minutesAgo(50))
    // A mention of someone else, and a deleted note, list nothing.
    await seedMentionNote({ ticketId: t2 }, someoneElse.id, minutesAgo(1))
    await seedMentionNote({ conversationId: c3 }, viewer.id, minutesAgo(1), { deleted: true })

    // A conversation paired with a ticket: the note on the ticket lists the
    // pair once, as its conversation, at the note's time.
    const pairConversation = await conversationAt(minutesAgo(200))
    const pairTicket = await seedTicket({ requester: requester.id })
    await testDb.insert(ticketConversations).values({
      ticketId: pairTicket.id,
      conversationId: pairConversation,
      ticketType: 'customer',
    })
    await seedMentionNote({ ticketId: pairTicket.id as TicketId }, viewer.id, minutesAgo(15))

    const expected = [c1, pairConversation, t1, c2, t2, c3]
    const actor = actorFor(viewer.id, SEE_ALL)
    for (const limit of [1, 2, 4, 50]) {
      expect(await allPages(actor, viewer.id, limit)).toEqual(expected)
    }
  })
})
