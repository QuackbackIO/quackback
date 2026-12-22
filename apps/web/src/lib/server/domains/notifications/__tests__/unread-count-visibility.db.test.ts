/**
 * The unread badge counts only bells the person can open. Once a bell's post
 * is deleted (or otherwise hidden from them) the list redacts it, so the
 * badge and the list's own unread count leave it out too. Other types check
 * their own source and the recipient's current permissions.
 *
 * Real Postgres in a rolled-back transaction.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import {
  createId,
  toUuid,
  type BoardId,
  type PostId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  boards,
  changelogCategories,
  changelogEntryCategories,
  changelogEntries,
  tickets,
  conversations,
  conversationParticipants,
  ticketConversations,
  inAppNotifications,
  posts,
  postComments,
  principal,
  user,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { getUnreadCount, getNotificationsForMember } = await import('../notification.service')

const fixture = await createDbTestFixture()
const tag = Math.random().toString(36).slice(2, 8)

describe.skipIf(!fixture.available)('unread badge visibility (real DB)', () => {
  let me: PrincipalId
  let actor: Actor
  let postId: PostId

  beforeEach(async () => {
    await fixture.begin()
    const userId = createId('user') as UserId
    me = createId('principal') as PrincipalId
    await testDb.insert(user).values({ id: userId, name: `Fan ${tag}`, email: `n-${tag}@x.io` })
    await testDb
      .insert(principal)
      .values({ id: me, userId, role: 'user', type: 'user', createdAt: new Date() })
    actor = {
      principalId: me,
      role: 'user',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(),
    }
    const boardId = createId('board') as BoardId
    await testDb.insert(boards).values({ id: boardId, name: `B ${tag}`, slug: `bell-${tag}` })
    postId = createId('post') as PostId
    await testDb
      .insert(posts)
      .values({ id: postId, boardId, title: `Followed ${tag}`, content: '', principalId: me })
    await testDb.insert(inAppNotifications).values([
      {
        id: createId('notification'),
        principalId: me,
        type: 'post_status_changed',
        title: 'Status changed to Planned',
        postId,
      },
      {
        id: createId('notification'),
        principalId: me,
        type: 'changelog_published',
        title: 'Something shipped',
      },
    ])
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('decodes TypeID references using the same UUID as the application and refuses invalid or crossed references', async () => {
    const id = createId('conversation')
    const [result] = await testDb
      .select({
        valid: sql<string>`qb_notification_target_id(${id},'conversation')::text`,
        wrong: sql<string | null>`qb_notification_target_id(${id},'ticket')::text`,
        tooBig: sql<
          string | null
        >`qb_notification_target_id('ticket_8'||repeat('0',25),'ticket')::text`,
        malformed: sql<
          string | null
        >`qb_notification_target_id('ticket_'||repeat('i',26),'ticket')::text`,
      })
      .from(principal)
      .where(eq(principal.id, me))
    expect(result).toEqual({ valid: toUuid(id), wrong: null, tooBig: null, malformed: null })
  })
  it('drops private and deleted comment previews and their counts even on an open post', async () => {
    const [comment] = await testDb
      .insert(postComments)
      .values({ postId, principalId: me, content: 'Private', isPrivate: true })
      .returning()
    await testDb.insert(inAppNotifications).values({
      principalId: me,
      type: 'comment_mentioned',
      title: 'Private',
      body: 'Internal',
      postId,
      commentId: comment!.id,
      metadata: { excerpt: 'Private' },
    })
    const admin: Actor = {
      ...actor,
      role: 'member',
      permissions: new Set([PERMISSIONS.COMMENT_VIEW_PRIVATE]),
    }
    expect(await getUnreadCount(me, admin)).toBe(3)
    expect(await getUnreadCount(me, actor)).toBe(2)
    const result = await getNotificationsForMember(me, {}, actor)
    expect(JSON.stringify(result)).not.toContain('Private')
    expect(result.notifications.find((n) => n.type === 'comment_mentioned')).toMatchObject({
      title: 'Notification',
      metadata: null,
      commentId: null,
      postId: null,
      post: null,
    })
    await testDb
      .update(postComments)
      .set({ deletedAt: new Date() })
      .where(eq(postComments.id, comment!.id))
    expect(await getUnreadCount(me, admin)).toBe(2)
  })
  it('rechecks chat previews and badge counts when a notification recipient is reassigned', async () => {
    const other = createId('principal')
    await testDb
      .insert(principal)
      .values({ id: other, role: 'user', type: 'anonymous', createdAt: new Date() })
    const [chat] = await testDb
      .insert(conversations)
      .values({ channel: 'messenger', visitorPrincipalId: other, assignedAgentPrincipalId: me })
      .returning()
    await testDb.insert(inAppNotifications).values({
      principalId: me,
      type: 'chat_message',
      title: 'Live preview',
      body: 'Internal',
      metadata: { conversationId: chat!.id },
    })
    const agent: Actor = {
      ...actor,
      role: 'member',
      permissions: new Set([PERMISSIONS.CONVERSATION_VIEW]),
    }
    expect(await getUnreadCount(me, agent)).toBe(3)
    await testDb
      .update(conversations)
      .set({ assignedAgentPrincipalId: other })
      .where(eq(conversations.id, chat!.id))
    const result = await getNotificationsForMember(me, {}, agent)
    expect(result.unreadCount).toBe(2)
    expect(result.notifications.find((row) => row.type === 'chat_message')).toMatchObject({
      title: 'Notification',
      metadata: null,
    })
    expect(JSON.stringify(result)).not.toContain('Live preview')
  })

  it('keeps page cursors usable across read and archive, and updates only visible sources', async () => {
    const { listVisible, changeVisible } = await import('../visible-inbox')
    const recipient = {
      principalId: me,
      actor,
      sources: { feedback: true, chat: false, settings: false },
    }
    const options = { limit: 1, unreadOnly: true }
    const first = await listVisible(recipient, options)
    expect(first.pagination.hasMore).toBe(true)
    const cursor = first.pagination.cursor!
    expect(cursor).toBe(first.data[0]!.id)

    const hidden = { ...recipient, sources: { ...recipient.sources, feedback: false } }
    expect((await listVisible(hidden, options)).data).toHaveLength(0)
    expect(await changeVisible(hidden, 'read')).toEqual({ count: 0 })
    await expect(changeVisible(hidden, 'read', cursor)).rejects.toMatchObject({
      code: 'NOTIFICATION_NOT_FOUND',
    })
    expect(await changeVisible(recipient, 'read', cursor)).toEqual({ count: 1 })
    expect(await changeVisible(recipient, 'archive')).toEqual({ count: 1 })
    const second = await listVisible(recipient, { ...options, cursor })
    expect(second.data).toHaveLength(1)
    expect(second.data[0]!.id).not.toBe(cursor)
    expect(second.pagination).toEqual({ hasMore: false, cursor: null })
    expect(await getUnreadCount(me, actor, recipient.sources)).toBe(1)
    expect(await getUnreadCount(me, actor, hidden.sources)).toBe(0)
  })

  it('keeps portal ticket updates for the requester but limits internal notes to the assigned agent', async () => {
    const { seedTicket } = await import('@/lib/server/__tests__/scope-seed')
    const ticket = await seedTicket({ requester: me, assignee: me })
    const metadata = { ticketId: ticket.id }
    await testDb.insert(inAppNotifications).values([
      {
        principalId: me,
        type: 'ticket_status_changed',
        title: 'Update',
        metadata: { ...metadata, audience: 'portal' },
      },
      { principalId: me, type: 'ticket_note_added', title: 'Internal', metadata },
      {
        principalId: me,
        type: 'ticket_replied',
        title: 'Agent reply',
        metadata: { ...metadata, audience: 'admin' },
      },
    ])
    const member: Actor = {
      ...actor,
      role: 'member',
      permissions: new Set([PERMISSIONS.TICKET_VIEW]),
    }
    const { listVisible } = await import('../visible-inbox')
    const titles = async (reader: Actor) =>
      (
        await listVisible(
          {
            actor: reader,
            principalId: me,
            sources: { chat: true, feedback: false, settings: false },
          },
          { limit: 10, unreadOnly: true }
        )
      ).data
        .map((n) => n.title)
        .sort()
    expect(await titles(actor)).toEqual(['Update'])
    expect(await titles(member)).toEqual(['Agent reply', 'Internal', 'Update'])
    expect(await getUnreadCount(me, member)).toBe(5)
    await testDb.update(tickets).set({ assigneePrincipalId: null }).where(eq(tickets.id, ticket.id))
    expect(await titles(member)).toEqual(['Update'])
    expect(await getUnreadCount(me, member)).toBe(3)
    await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, ticket.id))
    expect(await titles(actor)).toEqual([])
  })

  it('shows due-date bells to the assigned agent until the ticket moves on', async () => {
    const { seedTicket } = await import('@/lib/server/__tests__/scope-seed')
    const ticket = await seedTicket({ requester: me, assignee: me })
    await testDb.insert(inAppNotifications).values(
      (['ticket_due_soon', 'ticket_overdue'] as const).map((type) => ({
        principalId: me,
        type,
        title: type,
        metadata: { ticketId: ticket.id, audience: 'admin' },
      }))
    )
    const member: Actor = {
      ...actor,
      role: 'member',
      permissions: new Set([PERMISSIONS.TICKET_VIEW]),
    }
    expect(await getUnreadCount(me, member)).toBe(4)
    // A due-date bell is for teammates: being the requester does not open it.
    expect(await getUnreadCount(me, actor)).toBe(2)
    await testDb.update(tickets).set({ assigneePrincipalId: null }).where(eq(tickets.id, ticket.id))
    expect(await getUnreadCount(me, member)).toBe(2)
  })

  it('shows a watcher bell to the teammate who was added, for as long as they can see the ticket', async () => {
    const { seedTicket } = await import('@/lib/server/__tests__/scope-seed')
    const ticket = await seedTicket({ requester: me, assignee: me })
    await testDb.insert(inAppNotifications).values({
      principalId: me,
      type: 'ticket_subscriber_added',
      title: 'Added as a watcher',
      metadata: { ticketId: ticket.id, audience: 'admin' },
    })
    const member: Actor = {
      ...actor,
      role: 'member',
      permissions: new Set([PERMISSIONS.TICKET_VIEW]),
    }
    expect(await getUnreadCount(me, member)).toBe(3)
    // Being the requester does not open a teammate's bell.
    expect(await getUnreadCount(me, actor)).toBe(2)
    await testDb.update(tickets).set({ assigneePrincipalId: null }).where(eq(tickets.id, ticket.id))
    expect(await getUnreadCount(me, member)).toBe(2)
  })

  it('shows a shared ticket’s bells to the customer it is shared with, until it is unshared', async () => {
    const { seedTicket } = await import('@/lib/server/__tests__/scope-seed')
    const requester = createId('principal') as PrincipalId
    await testDb
      .insert(principal)
      .values({ id: requester, role: 'user', type: 'anonymous', createdAt: new Date() })
    const ticket = await seedTicket({ requester, assignee: null })
    const [chat] = await testDb
      .insert(conversations)
      .values({ channel: 'messenger', visitorPrincipalId: requester })
      .returning()
    await testDb
      .insert(ticketConversations)
      .values({ ticketId: ticket.id, conversationId: chat!.id, ticketType: 'customer' })
    await testDb.insert(inAppNotifications).values(
      (
        [
          ['ticket_replied', 'portal'],
          ['ticket_status_changed', 'portal'],
          ['ticket_replied', 'admin'],
          ['ticket_note_added', 'admin'],
        ] as const
      ).map(([type, audience]) => ({
        principalId: me,
        type,
        title: type,
        metadata: { ticketId: ticket.id, audience },
      }))
    )
    expect(await getUnreadCount(me, actor)).toBe(2)
    // A plain group-thread participant gets no access to the ticket.
    await testDb
      .insert(conversationParticipants)
      .values({ conversationId: chat!.id, principalId: me, threadAccess: false })
    expect(await getUnreadCount(me, actor)).toBe(2)
    await testDb
      .update(conversationParticipants)
      .set({ threadAccess: true })
      .where(eq(conversationParticipants.principalId, me))
    expect(await getUnreadCount(me, actor)).toBe(4)
    await testDb
      .delete(conversationParticipants)
      .where(eq(conversationParticipants.principalId, me))
    expect(await getUnreadCount(me, actor)).toBe(2)
  })

  it('shows the bell for being subscribed to a post while the post can be opened', async () => {
    await testDb.insert(inAppNotifications).values({
      principalId: me,
      type: 'post_subscriber_added',
      title: 'Subscribed',
      postId,
    })
    expect(await getUnreadCount(me, actor)).toBe(3)
    await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, postId))
    expect(await getUnreadCount(me, actor)).toBe(1)
  })

  it('rechecks both the entry segment and its category on each changelog read', async () => {
    const id = createId('changelog')
    const segment = createId('segment')
    const categorySegment = createId('segment')
    const category = createId('changelog_category')
    const actorInEntry = { ...actor, segmentIds: new Set([segment]) }
    const actorInBoth = { ...actor, segmentIds: new Set([segment, categorySegment]) }
    await testDb.insert(changelogEntries).values({
      id,
      title: 'Gated',
      content: 'Notes',
      locale: 'en',
      publishedAt: new Date(0),
      segmentIds: [segment],
    })
    await testDb.insert(inAppNotifications).values({
      principalId: me,
      type: 'changelog_published',
      title: 'Early release',
      metadata: { changelogId: id },
    })
    expect(await getUnreadCount(me, actor)).toBe(2)
    expect(await getUnreadCount(me, actorInEntry)).toBe(3)
    await testDb.insert(changelogCategories).values({
      id: category,
      name: 'Early ' + tag,
      color: '#aabbcc',
      segmentIds: [categorySegment],
    })
    await testDb
      .insert(changelogEntryCategories)
      .values({ categoryId: category, changelogEntryId: id })
    expect(await getUnreadCount(me, actorInEntry)).toBe(2)
    expect(await getUnreadCount(me, actorInBoth)).toBe(3)
    await testDb
      .update(changelogEntries)
      .set({ publishedAt: null })
      .where(eq(changelogEntries.id, id))
    expect(await getUnreadCount(me, actorInBoth)).toBe(2)
  })

  it('respects settings and status permissions independently of source access', async () => {
    const types = [
      'sending_domain_live',
      'sending_domain_needs_attention',
      'domain_needs_attention',
      'status_monitor_alert',
    ]
    await testDb
      .insert(inAppNotifications)
      .values(types.map((type) => ({ type, title: type, principalId: me })))
    const member: Actor = { ...actor, role: 'member' }
    const domain = { ...member, permissions: new Set([PERMISSIONS.SETTINGS_CUSTOM_DOMAIN]) }
    const settings = { ...member, permissions: new Set([PERMISSIONS.SETTINGS_MANAGE]) }
    const status = { ...member, permissions: new Set([PERMISSIONS.STATUS_VIEW]) }
    expect(await getUnreadCount(me, member)).toBe(2)
    expect(await getUnreadCount(me, domain)).toBe(3)
    expect(await getUnreadCount(me, settings)).toBe(5)
    expect(await getUnreadCount(me, status)).toBe(3)
    const onlyFeedback = { chat: false, settings: false, feedback: true }
    expect(await getUnreadCount(me, settings, onlyFeedback)).toBe(2)
    expect(await getUnreadCount(me, status, { ...onlyFeedback, feedback: false })).toBe(0)
  })

  it('counts every unread bell while the post is live', async () => {
    expect(await getUnreadCount(me, actor)).toBe(2)
  })

  it('leaves out a bell whose post was deleted, in the badge and in the list count', async () => {
    await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, postId))

    expect(await getUnreadCount(me, actor)).toBe(1)
    const list = await getNotificationsForMember(me, {}, actor)
    expect(list.unreadCount).toBe(1)
  })

  it('leaves out a bell whose post is held for moderation and not the reader’s', async () => {
    const other = createId('principal') as PrincipalId
    await testDb
      .insert(principal)
      .values({ id: other, role: 'user', type: 'anonymous', createdAt: new Date() })
    await testDb
      .update(posts)
      .set({ moderationState: 'pending', principalId: other })
      .where(eq(posts.id, postId))

    expect(await getUnreadCount(me, actor)).toBe(1)
  })
})
