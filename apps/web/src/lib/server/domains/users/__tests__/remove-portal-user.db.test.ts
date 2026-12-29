/**
 * Real-DB coverage for removePortalUser's authored-content re-attribution.
 *
 * Only Postgres can prove this: the failure being guarded against is the
 * ON DELETE RESTRICT foreign keys on posts / post_comments / conversations
 * aborting the principal delete, which a mocked executor cannot reproduce.
 * Each test runs inside the db-test-fixture rollback transaction, so
 * quackback_test stays clean, and the global `db` is rebound to that
 * transaction so the real service (and its own db.transaction, which becomes
 * a savepoint) runs unmodified.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  createId,
  type BoardId,
  type ConversationId,
  type PostCommentId,
  type PostId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  conversationMessages,
  conversations,
  eq,
  integrations,
  postCommentEditHistory,
  postComments,
  postEditHistory,
  posts,
  postVotes,
  principal,
  user,
} from '@/lib/server/db'
import { EXTERNAL_ID_KEY, extractExternalId } from '@/lib/server/domains/users/user.attributes'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))

import { DELETED_USER_PRINCIPAL_ID } from '@/lib/server/domains/principals/principal-reattribute'
import { removePortalUser } from '../user.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: principal.id, name: principal.displayName }).from(principal).limit(0)
    await db.select({ id: user.id }).from(user).limit(0)
    await db.select({ id: posts.id, author: posts.principalId }).from(posts).limit(0)
    await db
      .select({ id: postComments.id, author: postComments.principalId })
      .from(postComments)
      .limit(0)
    await db.select({ visitor: conversations.visitorPrincipalId }).from(conversations).limit(0)
    await db
      .select({ author: conversationMessages.principalId })
      .from(conversationMessages)
      .limit(0)
  },
})

const runSuffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedPortalUser(name: string): Promise<{ userId: UserId; principalId: PrincipalId }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: userId, name, email: `${name.toLowerCase()}-${runSuffix()}@example.com` })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'user',
    displayName: name,
    createdAt: new Date(),
  })
  return { userId, principalId }
}

async function seedBoard(): Promise<BoardId> {
  const boardId = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id: boardId, slug: `remove-user-${runSuffix()}`, name: 'Removal fixture board' })
  return boardId
}

async function seedPost(boardId: BoardId, author: PrincipalId, title: string): Promise<PostId> {
  const postId = createId('post') as PostId
  await testDb
    .insert(posts)
    .values({ id: postId, boardId, title, content: 'Seeded content', principalId: author })
  return postId
}

describe.skipIf(!fixture.available)('removePortalUser (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('removes an author and re-attributes their post to the deleted-user placeholder', async () => {
    const author = await seedPortalUser('Authoring Ada')
    const boardId = await seedBoard()
    const postId = await seedPost(boardId, author.principalId, 'Please add dark mode')

    await expect(removePortalUser(author.principalId)).resolves.toBeUndefined()

    const [gone] = await testDb
      .select({ id: principal.id })
      .from(principal)
      .where(eq(principal.id, author.principalId))
    expect(gone).toBeUndefined()

    const [post] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(post.title).toBe('Please add dark mode')
    expect(post.principalId).toBe(DELETED_USER_PRINCIPAL_ID)

    const [placeholder] = await testDb
      .select()
      .from(principal)
      .where(eq(principal.id, DELETED_USER_PRINCIPAL_ID))
    expect(placeholder).toMatchObject({ role: 'user', type: 'user', userId: null })
    expect(placeholder.displayName).toBe('Deleted user')
  })

  it('re-attributes comments and conversation threads, and cascades derived rows away', async () => {
    const author = await seedPortalUser('Chatty Chris')
    const boardId = await seedBoard()
    const postId = await seedPost(boardId, author.principalId, 'Bug in the exporter')

    const commentId = createId('post_comment') as PostCommentId
    await testDb.insert(postComments).values({
      id: commentId,
      postId,
      principalId: author.principalId,
      content: 'Still broken on 1.4',
    })

    const conversationId = createId('conversation') as ConversationId
    await testDb
      .insert(conversations)
      .values({ id: conversationId, visitorPrincipalId: author.principalId, channel: 'messenger' })
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: author.principalId,
      senderType: 'visitor',
      content: 'any update?',
    })

    await testDb.insert(postVotes).values({ postId, principalId: author.principalId })

    await removePortalUser(author.principalId)

    const [comment] = await testDb.select().from(postComments).where(eq(postComments.id, commentId))
    expect(comment.content).toBe('Still broken on 1.4')
    expect(comment.principalId).toBe(DELETED_USER_PRINCIPAL_ID)

    const [conversation] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(conversation.visitorPrincipalId).toBe(DELETED_USER_PRINCIPAL_ID)

    const [message] = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId))
    expect(message.principalId).toBe(DELETED_USER_PRINCIPAL_ID)

    // Votes are ON DELETE CASCADE: they are entitlement, not authored content,
    // and go with the principal rather than moving to the placeholder.
    const votes = await testDb.select().from(postVotes).where(eq(postVotes.postId, postId))
    expect(votes).toHaveLength(0)
  })

  it('removes someone who edited a post and a comment, and keeps the earlier versions', async () => {
    const author = await seedPortalUser('Editing Eve')
    const other = await seedPortalUser('Other Olu')
    const boardId = await seedBoard()
    const postId = await seedPost(boardId, author.principalId, 'Dark mode, please')
    const commentId = createId('post_comment') as PostCommentId
    await testDb.insert(postComments).values({
      id: commentId,
      postId,
      content: 'On mobile too',
      principalId: author.principalId,
    })
    await testDb.insert(postEditHistory).values([
      {
        postId,
        editorPrincipalId: author.principalId,
        previousTitle: 'Dark mode',
        previousContent: 'First version',
      },
      {
        postId,
        editorPrincipalId: other.principalId,
        previousTitle: 'Dark mode!',
        previousContent: 'Second version',
      },
    ])
    await testDb.insert(postCommentEditHistory).values({
      commentId,
      editorPrincipalId: author.principalId,
      previousContent: 'On mobile',
    })

    await removePortalUser(author.principalId)

    expect(
      await testDb.select().from(principal).where(eq(principal.id, author.principalId))
    ).toHaveLength(0)
    const postVersions = await testDb
      .select({
        editor: postEditHistory.editorPrincipalId,
        content: postEditHistory.previousContent,
      })
      .from(postEditHistory)
      .where(eq(postEditHistory.postId, postId))
    expect(postVersions).toHaveLength(2)
    expect(postVersions).toEqual(
      expect.arrayContaining([
        { editor: DELETED_USER_PRINCIPAL_ID, content: 'First version' },
        { editor: other.principalId, content: 'Second version' },
      ])
    )
    const commentVersions = await testDb
      .select({
        editor: postCommentEditHistory.editorPrincipalId,
        content: postCommentEditHistory.previousContent,
      })
      .from(postCommentEditHistory)
      .where(eq(postCommentEditHistory.commentId, commentId))
    expect(commentVersions).toEqual([{ editor: DELETED_USER_PRINCIPAL_ID, content: 'On mobile' }])
  })

  it('removes a former teammate who connected an integration, and leaves it connected', async () => {
    const former = await seedPortalUser('Former Fay')
    const [integration] = await testDb
      .insert(integrations)
      .values({
        integrationType: `remove-user-${runSuffix()}`,
        status: 'active',
        connectedByPrincipalId: former.principalId,
      })
      .returning({ id: integrations.id })

    await removePortalUser(former.principalId)

    expect(
      await testDb.select().from(principal).where(eq(principal.id, former.principalId))
    ).toHaveLength(0)
    const [after] = await testDb
      .select({ status: integrations.status, connectedBy: integrations.connectedByPrincipalId })
      .from(integrations)
      .where(eq(integrations.id, integration.id))
    expect(after).toEqual({ status: 'active', connectedBy: DELETED_USER_PRINCIPAL_ID })
  })

  it('clears the visitor email on the conversations it moves to the placeholder', async () => {
    const visitor = await seedPortalUser('Emailing Em')
    const conversationId = createId('conversation') as ConversationId
    await testDb.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: visitor.principalId,
      visitorEmail: 'em@customers.example',
      channel: 'messenger',
    })

    await removePortalUser(visitor.principalId)

    const [conversation] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(conversation.visitorPrincipalId).toBe(DELETED_USER_PRINCIPAL_ID)
    expect(conversation.visitorEmail).toBeNull()
  })

  it('reuses one placeholder across removals and refuses to remove the placeholder itself', async () => {
    const boardId = await seedBoard()
    const first = await seedPortalUser('First Fran')
    const second = await seedPortalUser('Second Sam')
    const firstPost = await seedPost(boardId, first.principalId, 'First idea')
    const secondPost = await seedPost(boardId, second.principalId, 'Second idea')

    await removePortalUser(first.principalId)
    await removePortalUser(second.principalId)

    const placeholders = await testDb
      .select({ id: principal.id })
      .from(principal)
      .where(eq(principal.id, DELETED_USER_PRINCIPAL_ID))
    expect(placeholders).toHaveLength(1)

    const rows = await testDb
      .select({ id: posts.id, author: posts.principalId })
      .from(posts)
      .where(eq(posts.principalId, DELETED_USER_PRINCIPAL_ID))
    expect(rows.map((r) => r.id).sort()).toEqual([firstPost, secondPost].sort())

    await expect(removePortalUser(DELETED_USER_PRINCIPAL_ID)).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
    })
    const [stillThere] = await testDb
      .select({ id: principal.id })
      .from(principal)
      .where(eq(principal.id, DELETED_USER_PRINCIPAL_ID))
    expect(stillThere).toBeDefined()
  })

  it('withdraws their votes from the post counts, on the canonical post of a merged thread', async () => {
    const boardId = await seedBoard()
    const author = await seedPortalUser('Author Abe')
    const voter = await seedPortalUser('Voting Vera')
    const voted = await seedPost(boardId, author.principalId, 'Voted idea')
    const untouched = await seedPost(boardId, author.principalId, 'Untouched idea')
    const canonical = await seedPost(boardId, author.principalId, 'Canonical idea')
    const source = await seedPost(boardId, author.principalId, 'Merged duplicate')
    await testDb.update(posts).set({ voteCount: 3 }).where(eq(posts.id, voted))
    await testDb.update(posts).set({ voteCount: 4 }).where(eq(posts.id, untouched))
    await testDb.update(posts).set({ voteCount: 2 }).where(eq(posts.id, canonical))
    await testDb.update(posts).set({ canonicalPostId: canonical }).where(eq(posts.id, source))
    await testDb.insert(postVotes).values([
      { postId: voted, principalId: voter.principalId },
      // A vote cast before the merge stays on the source; the thread's count
      // lives on the canonical post.
      { postId: source, principalId: voter.principalId },
    ])

    await removePortalUser(voter.principalId)

    const count = async (id: PostId) =>
      (await testDb.select({ n: posts.voteCount }).from(posts).where(eq(posts.id, id)))[0].n
    expect(await count(voted)).toBe(2)
    expect(await count(untouched)).toBe(4)
    expect(await count(canonical)).toBe(1)
    expect(await count(source)).toBe(0)
  })

  it('releases widget external_id so a later identify cannot resurrect the husk', async () => {
    const author = await seedPortalUser('Widget Wendy')
    await testDb
      .update(user)
      .set({
        externalId: 'staff-admin',
        metadata: JSON.stringify({ [EXTERNAL_ID_KEY]: 'staff-admin', plan: 'pro' }),
      })
      .where(eq(user.id, author.userId))

    await expect(removePortalUser(author.principalId)).resolves.toBeUndefined()

    const [row] = await testDb.select().from(user).where(eq(user.id, author.userId))
    expect(row).toBeDefined()
    expect(row.externalId).toBeNull()
    expect(extractExternalId(row.metadata)).toBeNull()
    expect(JSON.parse(row.metadata ?? '{}')).toMatchObject({ plan: 'pro' })
    expect(row.email).toMatch(/@example\.com$/)

    const [gone] = await testDb
      .select({ id: principal.id })
      .from(principal)
      .where(eq(principal.id, author.principalId))
    expect(gone).toBeUndefined()
  })
})
