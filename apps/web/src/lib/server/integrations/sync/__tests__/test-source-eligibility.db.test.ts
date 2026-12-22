import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PostId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  sql,
  user,
  principal,
  boards,
  posts,
  postComments,
  conversations,
  conversationMessages,
  tickets,
  ticketStatuses,
  ticketConversations,
  integrations,
  integrationSyncOperations,
} from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { installationIdentity } from '../identity'
import {
  syncSourceForActor,
  syncSourcesForActor,
  validateSyncSource,
  canDispatchSync,
} from '../eligibility'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// The provider is connected to a channel. Its optional AI assistant is off.
vi.mock('../availability', async (original) => ({
  ...(await original<typeof import('../availability')>()),
  readSlackAssistantEnabled: async () => false,
}))

const fixture = await createDbTestFixture()
let owner: PrincipalId, customer: PrincipalId, ordinary: PrincipalId
let actor: Actor
let integration: typeof integrations.$inferSelect
let ids: Record<string, string>

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  expect(process.env.DATABASE_URL).toMatch(/\/quackback_test(?:_\w+)?(?:\?|$)/)
  await fixture.begin()
  const ownerUser = createId('user'),
    ordinaryUser = createId('user'),
    customerUser = createId('user')
  owner = createId('principal')
  ordinary = createId('principal')
  customer = createId('principal')
  await testDb.insert(user).values([
    { id: ownerUser, name: 'Acme', email: `you+${ownerUser}@example.com` },
    { id: ordinaryUser, name: 'Acme user', email: `you+${ordinaryUser}@example.com` },
    { id: customerUser, name: 'Test customer', isAnonymous: true },
  ])
  await testDb.insert(principal).values([
    { id: owner, userId: ownerUser, type: 'user', role: 'admin', createdAt: new Date() },
    { id: ordinary, userId: ordinaryUser, type: 'user', role: 'user', createdAt: new Date() },
  ])
  await testDb.insert(principal).values({
    id: customer,
    userId: customerUser,
    type: 'anonymous',
    role: 'user',
    testOwnerPrincipalId: owner,
    createdAt: new Date(),
  })
  actor = {
    principalId: owner,
    principalType: 'user',
    role: 'admin',
    segmentIds: new Set(),
    permissions: new Set([
      PERMISSIONS.POST_VIEW_PRIVATE,
      PERMISSIONS.TICKET_VIEW_ALL,
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.INTEGRATION_MANAGE,
    ]),
  }
  const [board] = await testDb
    .insert(boards)
    .values({ name: 'Acme', slug: createId('board') })
    .returning()
  const [realPost, markedPost, identityPost] = await testDb
    .insert(posts)
    .values([
      { boardId: board.id, title: 'Acme real idea', content: '', principalId: ordinary },
      {
        boardId: board.id,
        title: 'Acme marked idea',
        content: '',
        principalId: ordinary,
        widgetMetadata: { test: 'true' },
      },
      { boardId: board.id, title: 'Acme test identity idea', content: '', principalId: customer },
    ])
    .returning()
  const [realComment, markedPostComment, identityComment] = await testDb
    .insert(postComments)
    .values([
      { postId: realPost.id, principalId: ordinary, content: 'Acme real comment' },
      { postId: markedPost.id, principalId: ordinary, content: 'Acme test post comment' },
      { postId: realPost.id, principalId: customer, content: 'Acme test identity comment' },
    ])
    .returning()
  const [realConversation, markedConversation, identityConversation] = await testDb
    .insert(conversations)
    .values([
      { visitorPrincipalId: ordinary, channel: 'messenger' },
      { visitorPrincipalId: owner, channel: 'messenger', customAttributes: { test: true } },
      { visitorPrincipalId: customer, channel: 'messenger' },
    ])
    .returning()
  const [realMessage, markedMessage, identityMessage] = await testDb
    .insert(conversationMessages)
    .values([
      {
        conversationId: realConversation.id,
        principalId: ordinary,
        senderType: 'visitor',
        content: 'Acme real message',
      },
      {
        conversationId: markedConversation.id,
        principalId: owner,
        senderType: 'visitor',
        content: 'Acme test conversation message',
      },
      {
        conversationId: realConversation.id,
        principalId: customer,
        senderType: 'visitor',
        content: 'Acme test identity message',
      },
    ])
    .returning()
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Acme open', slug: createId('ticket_status') })
    .returning()
  const [realTicket, markedTicket, identityTicket, linkedTicket] = await testDb
    .insert(tickets)
    .values([
      { title: 'Acme real request', statusId: status.id, requesterPrincipalId: ordinary },
      {
        title: 'Acme marked request',
        statusId: status.id,
        requesterPrincipalId: ordinary,
        customAttributes: { test: 'true' },
      },
      { title: 'Acme test identity request', statusId: status.id, requesterPrincipalId: customer },
      { title: 'Acme linked test request', statusId: status.id, requesterPrincipalId: ordinary },
    ])
    .returning()
  await testDb.insert(ticketConversations).values({
    ticketId: linkedTicket.id,
    conversationId: identityConversation.id,
    ticketType: 'customer',
  })
  ;[integration] = await testDb
    .insert(integrations)
    .values({ integrationType: 'slack', status: 'active', config: { channelId: 'ACME' } })
    .returning()
  ids = {
    realPost: realPost.id,
    markedPost: markedPost.id,
    identityPost: identityPost.id,
    realComment: realComment.id,
    markedPostComment: markedPostComment.id,
    identityComment: identityComment.id,
    realConversation: realConversation.id,
    markedConversation: markedConversation.id,
    identityConversation: identityConversation.id,
    realMessage: realMessage.id,
    markedMessage: markedMessage.id,
    identityMessage: identityMessage.id,
    realTicket: realTicket.id,
    markedTicket: markedTicket.id,
    identityTicket: identityTicket.id,
    linkedTicket: linkedTicket.id,
    realUser: ordinaryUser,
    testUser: customerUser,
  }
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function operation(
  sourceType: string,
  sourceId: string,
  kind = 'create',
  requestedBy: PrincipalId | null = owner
) {
  const [row] = await testDb
    .insert(integrationSyncOperations)
    .values({
      operationKey: crypto.randomUUID(),
      integrationId: integration.id,
      installation: installationIdentity(integration),
      provider: 'slack',
      direction: 'outbound',
      kind,
      sourceType,
      sourceId,
      requestedBy,
      destination: { channelId: 'ACME' },
      destinationKey: 'ACME',
    })
    .returning()
  return row
}

async function denied(sourceType: string, sourceId: string, kind = 'create') {
  expect(await syncSourceForActor({ sourceType, sourceId, kind }, actor)).toBeNull()
  for (const requestedBy of [owner, null]) {
    const row = await operation(sourceType, sourceId, kind, requestedBy)
    expect(await validateSyncSource(row)).toEqual({
      state: 'cancelled',
      errorCode: 'source_unavailable',
    })
    expect(await canDispatchSync(row, integration)).toBe(false)
  }
}
async function allowed(sourceType: string, sourceId: string) {
  expect(await syncSourceForActor({ sourceType, sourceId }, actor)).not.toBeNull()
  const row = await operation(sourceType, sourceId)
  expect(await validateSyncSource(row)).toBeNull()
  expect(await canDispatchSync(row, integration)).toBe(true)
}

it('blocks manual sync of test posts and comments while permitting real source dispatch', async () => {
  await allowed('post', ids.realPost)
  await allowed('comment', ids.realComment)
  // A legacy client marker is real data; only the test customer's identity is test.
  await allowed('post', ids.markedPost)
  await allowed('comment', ids.markedPostComment)
  await denied('post', ids.identityPost)
  await denied('comment', ids.identityComment)
})
it('blocks manual sync of test conversations and messages while permitting real source dispatch', async () => {
  await allowed('conversation', ids.realConversation)
  await allowed('message', ids.realMessage)
  await allowed('conversation', ids.markedConversation)
  await allowed('message', ids.markedMessage)
  await denied('conversation', ids.identityConversation)
  await denied('message', ids.identityMessage)
})
it('blocks test ticket issue creation by requester and linked thread before archive bypass', async () => {
  await allowed('ticket', ids.realTicket)
  await allowed('ticket', ids.markedTicket)
  for (const id of [ids.identityTicket, ids.linkedTicket]) {
    await denied('ticket', id)
    await denied('ticket', id, 'archive')
  }
})
it('matches single-ticket visibility for a page of mixed sources and different viewers', async () => {
  const page = [
    ids.realTicket,
    ids.identityTicket,
    ids.linkedTicket,
    ids.markedTicket,
    ids.realTicket,
    createId('ticket'),
  ]
  const inputs = page.map((sourceId) => ({ sourceType: 'ticket', sourceId }))
  const visible = await syncSourcesForActor(inputs, actor)
  const real = { id: ids.realTicket, title: 'Acme real request' }
  const marked = { id: ids.markedTicket, title: 'Acme marked request' }
  expect(visible).toEqual([real, null, null, marked, real, null])
  const restricted: Actor = { ...actor, role: 'member', permissions: new Set() }
  expect(await syncSourcesForActor(inputs, restricted)).toEqual(inputs.map(() => null))
  expect(await syncSourcesForActor([], actor)).toEqual([])
  for (const [index, input] of inputs.entries()) {
    expect(await syncSourceForActor(input, actor)).toEqual(visible[index])
  }
})

it('resolves a mixed page through its parents in order and filters test identities', async () => {
  const inputs = [
    ['post', ids.realPost],
    ['comment', ids.identityComment],
    ['ticket', ids.realTicket],
    ['message', ids.realMessage],
    ['post', ids.identityPost],
    ['conversation', ids.realConversation],
    ['comment', ids.realComment],
    ['message', ids.identityMessage],
    ['conversation', ids.identityConversation],
    ['ticket', ids.linkedTicket],
    ['user', ids.realUser],
    ['user', ids.testUser],
  ].map(([sourceType, sourceId]) => ({ sourceType, sourceId }))
  const rows = await syncSourcesForActor(inputs, actor)
  expect(rows.map((r) => r?.id ?? null)).toEqual([
    ids.realPost,
    null,
    ids.realTicket,
    ids.realConversation,
    null,
    ids.realConversation,
    ids.realPost,
    null,
    null,
    null,
    ids.realUser,
    null,
  ])
  for (const [index, input] of inputs.entries()) {
    expect(await syncSourceForActor(input, actor)).toEqual(rows[index])
  }
})
it('rechecks visibility on every page and keeps a deleted title out of archives', async () => {
  const postId = ids.realPost as PostId
  const conversationId = ids.realConversation as ConversationId
  const [comment, removed, other] = await testDb
    .insert(postComments)
    .values([
      { postId, principalId: ordinary, content: 'Private later' },
      { postId, principalId: ordinary, content: 'Removed later' },
      { postId: ids.identityPost as PostId, principalId: ordinary, content: 'Hidden parent' },
    ])
    .returning()
  const [note, deletedMessage, hidden] = await testDb
    .insert(conversationMessages)
    .values([
      { conversationId, principalId: owner, senderType: 'agent', content: 'Later internal' },
      { conversationId, principalId: owner, senderType: 'agent', content: 'Later deleted' },
      {
        conversationId: ids.identityConversation as ConversationId,
        principalId: owner,
        senderType: 'agent',
        content: 'Test thread',
      },
    ])
    .returning()
  const inputs = [
    ...[comment, removed, other].map((c) => ({ sourceType: 'comment', sourceId: c.id })),
    ...[note, deletedMessage, hidden].map((m) => ({ sourceType: 'message', sourceId: m.id })),
  ]
  const before = await syncSourcesForActor(inputs, actor)
  expect(before.map((r) => r?.id ?? null)).toEqual([
    postId,
    postId,
    null,
    conversationId,
    conversationId,
    null,
  ])
  await testDb.update(postComments).set({ isPrivate: true }).where(eq(postComments.id, comment.id))
  await testDb
    .update(postComments)
    .set({ deletedAt: new Date() })
    .where(eq(postComments.id, removed.id))
  await testDb
    .update(conversationMessages)
    .set({ isInternal: true })
    .where(eq(conversationMessages.id, note.id))
  await testDb
    .update(conversationMessages)
    .set({ deletedAt: new Date() })
    .where(eq(conversationMessages.id, deletedMessage.id))
  expect(await syncSourcesForActor(inputs, actor)).toEqual(inputs.map(() => null))

  await testDb.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, postId))
  const archived = await syncSourcesForActor(
    [
      { sourceType: 'post', sourceId: postId, kind: 'create' },
      { sourceType: 'post', sourceId: postId, kind: 'archive' },
      { sourceType: 'comment', sourceId: ids.realComment, kind: 'archive' },
    ],
    actor
  )
  expect(archived).toEqual([null, { id: postId, title: 'Deleted feedback' }, null])
})

it('blocks external sync of the test customer identity and permits a real user', async () => {
  await allowed('user', ids.realUser)
  await denied('user', ids.testUser)
})

it('keeps conversation and message titles within the current assignment', async () => {
  const conversationId = ids.realConversation as ConversationId
  const inputs = [
    { sourceType: 'conversation', sourceId: conversationId },
    { sourceType: 'message', sourceId: ids.realMessage },
  ]
  const limited: Actor = { ...actor, permissions: new Set([PERMISSIONS.CONVERSATION_VIEW]) }
  await testDb
    .update(conversations)
    .set({ assignedAgentPrincipalId: owner })
    .where(eq(conversations.id, conversationId))
  expect((await syncSourcesForActor(inputs, limited)).map((s) => s?.id)).toEqual([
    conversationId,
    conversationId,
  ])
  // A former teammate counts as unassigned. Use an active teammate here.
  await testDb.update(principal).set({ role: 'member' }).where(eq(principal.id, ordinary))
  await testDb
    .update(conversations)
    .set({ assignedAgentPrincipalId: ordinary })
    .where(eq(conversations.id, conversationId))
  expect(await syncSourcesForActor(inputs, limited)).toEqual([null, null])
  expect((await syncSourcesForActor(inputs, actor)).map((s) => s?.id)).toEqual([
    conversationId,
    conversationId,
  ])
})

it('follows publication and board deletion for both post and comment sources', async () => {
  const postId = ids.realPost as PostId
  const inputs = [
    { sourceType: 'post', sourceId: postId },
    { sourceType: 'comment', sourceId: ids.realComment },
  ]
  const reader: Actor = { ...actor, permissions: new Set([PERMISSIONS.INTEGRATION_MANAGE]) }
  const [post] = await testDb
    .update(posts)
    .set({ moderationState: 'published' })
    .where(eq(posts.id, postId))
    .returning()
  expect((await syncSourcesForActor(inputs, reader)).map((s) => s?.id)).toEqual([postId, postId])
  await testDb.update(posts).set({ moderationState: 'pending' }).where(eq(posts.id, postId))
  expect(await syncSourcesForActor(inputs, reader)).toEqual([null, null])
  expect((await syncSourcesForActor(inputs, actor)).map((s) => s?.id)).toEqual([postId, postId])
  await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, post.boardId))
  expect(await syncSourcesForActor(inputs, actor)).toEqual([null, null])
})

it('carries sub-millisecond timestamps and tied IDs across a sync-history page', async () => {
  const { listSyncHistory } = await import('../history')
  const rows = await testDb
    .insert(integrationSyncOperations)
    .values(
      Array.from({ length: 28 }, (_, index) => ({
        operationKey: crypto.randomUUID(),
        integrationId: integration.id,
        installation: installationIdentity(integration),
        provider: 'slack',
        direction: 'outbound' as const,
        kind: 'create',
        sourceType: 'post',
        sourceId: ids.realPost,
        requestedBy: owner,
        destination: { channelId: 'ACME' },
        destinationKey: 'ACME',
        createdAt: sql`date_trunc('millisecond',now()) + ${index < 4 ? 2 : index} * interval '1 microsecond'`,
      }))
    )
    .returning()
  const query = { provider: 'slack', filter: 'all' } as const
  const first = await listSyncHistory(query, actor)
  expect(first.available).toBe(true)
  expect(first.items).toHaveLength(25)
  expect(first.nextCursor?.at).toMatch(/\.\d{3}002Z$/)
  const second = await listSyncHistory({ ...query, cursor: first.nextCursor! }, actor)
  expect(second.nextCursor).toBeNull()
  expect(second.items).toHaveLength(3)
  expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual(
    rows.map((r) => r.id).sort()
  )
})
