/**
 * Real-Postgres proof of the daily `post-retention` job: a post deleted more
 * than 30 days ago goes for good with everything on it, and nothing else does.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type PostCommentId,
  type PostId,
  type PrincipalId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  files,
  inArray,
  postCommentEditHistory,
  postComments,
  postEditHistory,
  posts,
  postVotes,
  principal,
} from '@/lib/server/db'
import { purgeDeletedPosts, runPostRetention } from '../post.retention'
import { restorePost } from '../post.user-actions'

const fixture = await createDbTestFixture()
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)

let author: PrincipalId
let boardId: BoardId

async function post(values: Partial<typeof posts.$inferInsert> = {}): Promise<PostId> {
  const id = createId('post') as PostId
  await testDb
    .insert(posts)
    .values({ id, boardId, title: 'Dark mode', content: 'Please', principalId: author, ...values })
  return id
}

async function remaining(ids: PostId[]): Promise<PostId[]> {
  const rows = await testDb.select({ id: posts.id }).from(posts).where(inArray(posts.id, ids))
  return ids.filter((id) => rows.some((row) => row.id === id))
}

describe.skipIf(!fixture.available)('post retention', () => {
  beforeEach(async () => {
    await fixture.begin()
    author = createId('principal') as PrincipalId
    await testDb
      .insert(principal)
      .values({ id: author, type: 'anonymous', role: 'user', createdAt: new Date() })
    boardId = createId('board') as BoardId
    await testDb
      .insert(boards)
      .values({ id: boardId, slug: `retention-${boardId}`, name: 'Retention' })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('removes posts deleted more than 30 days ago, and keeps younger and live ones', async () => {
    const old = await post({ deletedAt: daysAgo(31) })
    const recent = await post({ deletedAt: daysAgo(29) })
    const live = await post({ createdAt: daysAgo(400) })

    await runPostRetention()

    expect(await remaining([old, recent, live])).toEqual([recent, live])
  })

  it('leaves alone every post that can still be restored', async () => {
    const recent = await post({ deletedAt: daysAgo(29) })
    await runPostRetention()
    await expect(restorePost(recent)).resolves.toMatchObject({ id: recent, deletedAt: null })
  })

  it('takes the comments, votes and earlier versions, and frees the files to be removed', async () => {
    const old = await post({ deletedAt: daysAgo(31) })
    const commentId = createId('post_comment') as PostCommentId
    await testDb
      .insert(postComments)
      .values({ id: commentId, postId: old, content: 'Same here', principalId: author })
    await testDb.insert(postVotes).values({ postId: old, principalId: author })
    await testDb.insert(postEditHistory).values({
      postId: old,
      editorPrincipalId: author,
      previousTitle: 'Dark',
      previousContent: 'Pls',
    })
    await testDb
      .insert(postCommentEditHistory)
      .values({ commentId, editorPrincipalId: author, previousContent: 'Same' })
    const [file] = await testDb
      .insert(files)
      .values({
        name: 'screenshot.png',
        contentType: 'image/png',
        family: 'image',
        size: 1,
        sha256: 'test',
        source: 'post',
        storageKey: `attachments/${commentId}.png`,
        postId: old,
        attachedAt: daysAgo(40),
      })
      .returning({ id: files.id })

    await runPostRetention()

    expect(await remaining([old])).toEqual([])
    expect(
      await testDb.select().from(postComments).where(eq(postComments.postId, old))
    ).toHaveLength(0)
    expect(await testDb.select().from(postVotes).where(eq(postVotes.postId, old))).toHaveLength(0)
    expect(
      await testDb.select().from(postEditHistory).where(eq(postEditHistory.postId, old))
    ).toHaveLength(0)
    expect(
      await testDb
        .select()
        .from(postCommentEditHistory)
        .where(eq(postCommentEditHistory.commentId, commentId))
    ).toHaveLength(0)
    // What file-retention looks for: a file that was attached and has no owner.
    const [left] = await testDb.select().from(files).where(eq(files.id, file.id))
    expect(left).toMatchObject({ postId: null, commentId: null, messageId: null })
    expect(left.attachedAt).not.toBeNull()
  })

  it('keeps a post turned down in review, but not a pending one somebody deleted', async () => {
    const rejected = await post({ moderationState: 'pending', deletedAt: daysAgo(60) })
    const deleted = await post({
      moderationState: 'pending',
      deletedAt: daysAgo(60),
      deletedByPrincipalId: author,
    })

    await runPostRetention()

    expect(await remaining([rejected, deleted])).toEqual([rejected])
  })

  it('keeps a post that others are still merged into', async () => {
    const canonical = await post({ deletedAt: daysAgo(60) })
    const duplicate = await post({ canonicalPostId: canonical, mergedAt: daysAgo(90) })

    await runPostRetention()

    expect(await remaining([canonical, duplicate])).toEqual([canonical, duplicate])
  })

  it('takes a post once every post merged into it has gone too', async () => {
    // Oldest first, so the first batch meets the post before its duplicates.
    const canonical = await post({ deletedAt: daysAgo(90) })
    const middle = await post({ deletedAt: daysAgo(60), canonicalPostId: canonical })
    const last = await post({ deletedAt: daysAgo(31), canonicalPostId: middle })

    await runPostRetention()

    expect(await remaining([canonical, middle, last])).toEqual([])
  })

  it('refuses a batch size that would never finish', async () => {
    await expect(purgeDeletedPosts({ batchSize: 0 })).rejects.toThrow(RangeError)
  })

  it('works through more posts than fit in one batch', async () => {
    const old = await Promise.all(Array.from({ length: 5 }, () => post({ deletedAt: daysAgo(31) })))
    expect((await purgeDeletedPosts({ batchSize: 2 })).deleted).toBeGreaterThanOrEqual(5)
    expect(await remaining(old)).toEqual([])
  })
})
