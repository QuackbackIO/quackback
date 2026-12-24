/**
 * Real-DB coverage for files owned by posts and comments: how a file is taken
 * (re-keyed in place, or copied when something else already owns it), what a
 * replace-set update drops, and what the retention sweep then does. Storage is
 * the only double: an in-memory set of object keys.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDbTestFixture, guardedTestDb, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  conversationMessages,
  conversations,
  eq,
  files,
  postComments,
  posts,
  principal,
  sql,
} from '@/lib/server/db'
import type { ConversationAttachment, FilePreviewMeta } from '@/lib/server/db'
import type { FileId, PostCommentId, PostId, PrincipalId } from '@quackback/ids'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

// The guarded handle: using the shared `db` inside a transaction throws, as it
// would hang in production.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

/** Every object in the bucket. */
const objects = new Set<string>()
const copied: Array<{ from: string; to: string }> = []
const deleted: string[] = []
/** Storage whose credentials do not resolve: no link can be minted. */
let noLinks = false
/** Runs once, during the next object delete: what happens while the sweep is mid-batch. */
let duringNextDelete: (() => Promise<void>) | null = null
vi.mock('@/lib/server/storage/s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/storage/s3')>()
  return {
    ...actual,
    copyObject: vi.fn(async (from: string, to: string) => {
      if (!objects.has(from)) throw new actual.StorageObjectMissingError(from)
      objects.add(to)
      copied.push({ from, to })
    }),
    deleteObject: vi.fn(async (key: string) => {
      const hook = duringNextDelete
      duringNextDelete = null
      await hook?.()
      objects.delete(key)
      deleted.push(key)
    }),
    getPublicUrlOrNull: (key: string | null | undefined) =>
      key && !noLinks ? `/api/storage/${key}?read=fresh` : null,
  }
})

const enqueued: Array<{ queue: string; payload: unknown; dedupeKey?: string }> = []
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async (input: { queue: string; payload: unknown; dedupeKey?: string }) => {
    enqueued.push(input)
    return { inserted: true, jobId: 'job_x' }
  }),
}))

import {
  prepareAttachments,
  attachFilesToPost,
  attachFilesToComment,
  MAX_OWNER_ATTACHMENTS,
} from '../files.attach'
import { linkFilesToMessage, resolveAttachments, type AttachmentSender } from '../files.service'
import { sweepFileRetention } from '../files.retention'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id, postId: files.postId }).from(files).limit(0)
  },
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date()
const later = (ms: number) => new Date(NOW.getTime() + ms)

const TEAM: AttachmentSender = { canAttachAnyFile: true }
/** A caller that checked for itself that the sender may read the files where they are. */
const ELSEWHERE = { copyFilesOwnedElsewhere: true }

let seq = 0
/** A staged upload: a `files/` row whose objects are in the bucket. */
async function upload(
  overrides: Partial<typeof files.$inferInsert> & { meta?: FilePreviewMeta } = {}
) {
  seq += 1
  const storageKey = `files/2026/12/${randomUUID()}-diag${seq}.txt`
  const [row] = await testDb
    .insert(files)
    .values({
      storageKey,
      name: `diag${seq}.txt`,
      contentType: 'text/plain',
      family: 'text',
      size: 12,
      sha256: 'b'.repeat(64),
      source: 'api',
      previewStatus: 'ready',
      ...overrides,
    })
    .returning()
  for (const key of [row!.storageKey, row!.meta?.thumbKey, row!.meta?.renditionKey]) {
    if (key) objects.add(key)
  }
  return row!
}

async function fileRow(id: string) {
  const [row] = await testDb
    .select()
    .from(files)
    .where(eq(files.id, id as FileId))
  return row!
}

async function newPrincipal(): Promise<PrincipalId> {
  const [p] = await testDb
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  return p!.id as PrincipalId
}

async function newPost(): Promise<PostId> {
  const author = await newPrincipal()
  const [board] = await testDb
    .insert(boards)
    .values({ name: 'Bugs', slug: `bugs-${randomUUID()}` })
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({
      boardId: board!.id,
      title: 'Crash on start',
      content: 'See file',
      principalId: author,
    })
    .returning()
  return post!.id
}

async function newComment(postId: PostId): Promise<PostCommentId> {
  const author = await newPrincipal()
  const [comment] = await testDb
    .insert(postComments)
    .values({ postId, principalId: author, content: 'Same here' })
    .returning()
  return comment!.id
}

async function postAttachments(postId: PostId) {
  const [row] = await testDb
    .select({ attachments: posts.attachments })
    .from(posts)
    .where(eq(posts.id, postId))
  return row!.attachments
}

async function commentAttachments(commentId: PostCommentId) {
  const [row] = await testDb
    .select({ attachments: postComments.attachments })
    .from(postComments)
    .where(eq(postComments.id, commentId))
  return row!.attachments
}

/** Put `ids` on a post as a team member would: the whole set the post should carry. */
async function setPostFiles(
  postId: PostId,
  ids: string[],
  sender: AttachmentSender = TEAM,
  options: { copyFilesOwnedElsewhere?: boolean } = {}
) {
  const prepared = await prepareAttachments(
    ids.map((fileId) => ({ fileId })),
    sender,
    { postId },
    options
  )
  return guardedTestDb.transaction((tx) => attachFilesToPost(tx, prepared, postId))
}

async function setCommentFiles(commentId: PostCommentId, ids: string[]) {
  const prepared = await prepareAttachments(
    ids.map((fileId) => ({ fileId })),
    TEAM,
    { commentId }
  )
  return guardedTestDb.transaction((tx) => attachFilesToComment(tx, prepared, commentId))
}

async function messageWith(attachments: ConversationAttachment[] | null) {
  const visitor = await newPrincipal()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor, channel: 'messenger' })
    .returning()
  const [m] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: conversation!.id,
      principalId: visitor,
      senderType: 'visitor',
      content: 'hi',
      attachments,
    })
    .returning()
  return m!
}

/**
 * The rows a build from before posts could own files would sweep: its batch
 * query, word for word (origin/main `files.retention.ts`, both phases). After
 * a rollback that build runs this against rows this build wrote. Returns the
 * storage keys of the rows it selects.
 */
async function selectedByThePreviousBuildsSweep(now: Date): Promise<string[]> {
  const unsentBefore = new Date(now.getTime() - DAY)
  const result = await testDb.execute(sql`
    SELECT storage_key FROM files
    WHERE (
        (attached_at IS NULL AND created_at < ${unsentBefore.toISOString()}::timestamptz)
        OR (attached_at IS NOT NULL AND message_id IS NULL)
      )
      AND deleted_at IS NULL
      AND storage_key LIKE 'files/%'
  `)
  return getExecuteRows<{ storage_key: string }>(result).map((r) => r.storage_key)
}

describe.skipIf(!fixture.available)('files owned by posts and comments (real DB)', () => {
  beforeEach(async () => {
    await fixture.begin()
    objects.clear()
    copied.length = 0
    deleted.length = 0
    enqueued.length = 0
    duringNextDelete = null
    noLinks = false
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('removes a slow original copy if its thumbnail copy fails first', async () => {
    const file = await upload({ meta: { thumbKey: 'files/review-thumb.webp' } })
    objects.delete(file.meta!.thumbKey!)
    const { copyObject } = await import('@/lib/server/storage/s3')
    vi.mocked(copyObject).mockImplementationOnce(async (_from, to) => {
      await new Promise<void>((done) => setImmediate(done))
      objects.add(to)
    })
    await expect(prepareAttachments([{ fileId: file.id }], TEAM, null)).rejects.toThrow()
    await new Promise<void>((done) => setImmediate(done))
    await sweepFileRetention({ now: later(2 * DAY) })
    expect([...objects].filter((key) => key.startsWith('attachments/'))).toEqual([])
  })

  describe('taking a staged upload', () => {
    it('keeps the file id and moves the row and its objects out of the staging prefix', async () => {
      const staged = await upload()
      // Derived objects sit beside the original, as the preview job writes them.
      const thumbKey = `${staged.storageKey}.thumb.webp`
      const renditionKey = `${staged.storageKey}.rendition.jpg`
      await testDb
        .update(files)
        .set({ meta: { lines: 3, thumbKey, renditionKey } })
        .where(eq(files.id, staged.id))
      objects.add(thumbKey)
      objects.add(renditionKey)
      const postId = await newPost()

      const snapshots = await setPostFiles(postId, [staged.id])

      const row = await fileRow(staged.id)
      expect(row.postId).toBe(postId)
      expect(row.commentId).toBeNull()
      expect(row.messageId).toBeNull()
      expect(row.attachedAt).toBeInstanceOf(Date)
      expect(row.storageKey.startsWith('attachments/')).toBe(true)
      expect(row.meta.thumbKey).toBe(`${row.storageKey}.thumb.webp`)
      expect(row.meta.renditionKey).toBe(`${row.storageKey}.rendition.jpg`)
      expect(row.meta.lines).toBe(3)
      // Every object the row names exists; the staged ones are gone.
      for (const key of [row.storageKey, row.meta.thumbKey!, row.meta.renditionKey!]) {
        expect(objects.has(key)).toBe(true)
      }
      expect(deleted.sort()).toEqual([staged.storageKey, thumbKey, renditionKey].sort())
      expect([...objects].some((k) => k.startsWith('files/'))).toBe(false)

      expect(snapshots).toHaveLength(1)
      expect(snapshots[0]).toMatchObject({
        fileId: staged.id,
        name: staged.name,
        contentType: 'text/plain',
        size: 12,
        family: 'text',
      })
      // No storage link is stored on a post: the read path mints one per request.
      expect(JSON.stringify(snapshots)).not.toContain('read=')
      expect(await postAttachments(postId)).toEqual(snapshots)
      expect((await testDb.select().from(files)).filter((f) => f.postId === postId)).toHaveLength(1)
    })

    it('does nothing when the same set is sent again', async () => {
      const staged = await upload()
      const postId = await newPost()
      const first = await setPostFiles(postId, [staged.id])
      const before = await fileRow(staged.id)
      copied.length = 0
      deleted.length = 0

      // Sent by someone who did not upload it: a file already on the post is not re-checked.
      const stranger = await newPrincipal()
      const second = await setPostFiles(postId, [staged.id], {
        principalId: stranger,
        canAttachAnyFile: false,
      })

      expect(second).toEqual(first)
      expect(copied).toEqual([])
      expect(deleted).toEqual([])
      expect(await fileRow(staged.id)).toEqual(before)
      expect(await postAttachments(postId)).toEqual(first)
    })

    it('writes through the transaction it is given and deletes the staged objects only after it commits', async () => {
      const staged = await upload()
      const postId = await newPost()
      const prepared = await prepareAttachments([{ fileId: staged.id }], TEAM, { postId })

      let deletedInside: string[] | null = null
      await guardedTestDb.transaction(async (tx) => {
        await attachFilesToPost(tx, prepared, postId)
        deletedInside = [...deleted]
      })

      expect(deletedInside).toEqual([])
      expect(deleted).toEqual([staged.storageKey])
      expect((await fileRow(staged.id)).postId).toBe(postId)
    })

    it('keeps the staged file as it was when the transaction rolls back', async () => {
      const staged = await upload()
      const postId = await newPost()
      const prepared = await prepareAttachments([{ fileId: staged.id }], TEAM, { postId })

      expect(copied).toHaveLength(1)

      // What a caller does around the owner's transaction.
      const write = async () => {
        try {
          await guardedTestDb.transaction(async (tx) => {
            await attachFilesToPost(tx, prepared, postId)
            throw new Error('the post write failed')
          })
        } catch (err) {
          await prepared.discard()
          throw err
        }
      }
      await expect(write()).rejects.toThrow('the post write failed')

      const row = await fileRow(staged.id)
      expect(row.storageKey).toBe(staged.storageKey)
      expect(row.postId).toBeNull()
      expect(row.attachedAt).toBeNull()
      expect(await postAttachments(postId)).toBeNull()
      // The staged object stays; the copy made for the post is deleted.
      expect(objects.has(staged.storageKey)).toBe(true)
      expect(deleted).toEqual([copied[0]!.to])
      expect([...objects]).toEqual([staged.storageKey])
    })

    it('never deletes the copies once the owner has them, whatever discards later', async () => {
      const staged = await upload()
      const sent = await upload({ attachedAt: NOW })
      const postId = await newPost()
      const prepared = await prepareAttachments(
        [{ fileId: staged.id }, { fileId: sent.id }],
        TEAM,
        { postId },
        ELSEWHERE
      )
      const snapshots = await guardedTestDb.transaction((tx) =>
        attachFilesToPost(tx, prepared, postId)
      )
      deleted.length = 0

      // A caller whose catch runs for a failure after the commit.
      await prepared.discard()

      expect(deleted).toEqual([])
      for (const snapshot of snapshots) {
        expect(objects.has((await fileRow(snapshot.fileId!)).storageKey)).toBe(true)
      }
    })

    it('deletes the copies when the owner is not there to take them', async () => {
      const staged = await upload()
      const prepared = await prepareAttachments([{ fileId: staged.id }], TEAM, null)
      const missing = 'post_01h455vb4pex5vsknk084sn02q' as PostId

      await expect(
        guardedTestDb.transaction((tx) => attachFilesToPost(tx, prepared, missing))
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

      expect([...objects]).toEqual([staged.storageKey])
    })

    it("leaves alone a stored key that is not the file pipeline's", async () => {
      const staged = await upload({ meta: { thumbKey: 'post-images/2026/12/shared-thumb.webp' } })
      const postId = await newPost()

      await setPostFiles(postId, [staged.id])

      // Copied for the post, but the original is someone else's to delete.
      expect(objects.has('post-images/2026/12/shared-thumb.webp')).toBe(true)
      expect(deleted).toEqual([staged.storageKey])
      const row = await fileRow(staged.id)
      expect(row.meta.thumbKey!.startsWith('attachments/')).toBe(true)
      expect(objects.has(row.meta.thumbKey!)).toBe(true)
    })

    it('refuses a sender with no identity, even for a file nobody is recorded as uploading', async () => {
      const anonymousUpload = await upload({ uploadedById: null })

      await expect(
        prepareAttachments([{ fileId: anonymousUpload.id }], { canAttachAnyFile: false }, null)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(
        prepareAttachments(
          [{ fileId: anonymousUpload.id }],
          { principalId: null, canAttachAnyFile: false },
          null
        )
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(copied).toEqual([])
    })

    it('takes a file for a comment the same way', async () => {
      const staged = await upload()
      const postId = await newPost()
      const commentId = await newComment(postId)

      const snapshots = await setCommentFiles(commentId, [staged.id])

      const row = await fileRow(staged.id)
      expect(row.commentId).toBe(commentId)
      expect(row.postId).toBeNull()
      expect(row.storageKey.startsWith('attachments/')).toBe(true)
      expect(await commentAttachments(commentId)).toEqual(snapshots)
      expect(snapshots[0]!.fileId).toBe(staged.id)
    })

    it("refuses someone else's upload unless the sender is on the team", async () => {
      const uploader = await newPrincipal()
      const other = await newPrincipal()
      const staged = await upload({ uploadedById: uploader })

      await expect(
        prepareAttachments(
          [{ fileId: staged.id }],
          { principalId: other, canAttachAnyFile: false },
          null
        )
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      expect(copied).toEqual([])

      const prepared = await prepareAttachments(
        [{ fileId: staged.id }],
        { principalId: uploader, canAttachAnyFile: false },
        null
      )
      const postId = await newPost()
      expect(
        await guardedTestDb.transaction((tx) => attachFilesToPost(tx, prepared, postId))
      ).toHaveLength(1)
    })

    it('refuses an unknown id, a malformed id and more than the cap', async () => {
      await expect(
        prepareAttachments([{ fileId: 'file_01h455vb4pex5vsknk084sn02q' }], TEAM, null)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
      await expect(prepareAttachments([{ fileId: 'nope' }], TEAM, null)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      })
      const many = []
      for (let i = 0; i <= MAX_OWNER_ATTACHMENTS; i++) many.push({ fileId: (await upload()).id })
      await expect(prepareAttachments(many, TEAM, null)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      })
      expect(MAX_OWNER_ATTACHMENTS).toBe(10)
      expect(copied).toEqual([])
    })
  })

  describe('taking a file something else owns', () => {
    it('refuses it to everyone but its uploader, team included, the way it refuses an unknown id', async () => {
      const uploader = await newPrincipal()
      const teammate = await newPrincipal()
      const team: AttachmentSender = { principalId: teammate, canAttachAnyFile: true }
      const onMessage = await upload({ uploadedById: uploader, attachedAt: NOW })
      const onPost = await upload({ uploadedById: uploader })
      const firstPost = await newPost()
      await setPostFiles(firstPost, [onPost.id])
      const onComment = await upload({ uploadedById: uploader })
      await setCommentFiles(await newComment(firstPost), [onComment.id])
      // Gone as well: the sender is told nothing about a file that is not theirs to copy.
      const swept = await upload({ uploadedById: uploader, attachedAt: NOW, deletedAt: NOW })
      const nobodys = await upload({ uploadedById: null, attachedAt: NOW })
      copied.length = 0

      const unknown = await prepareAttachments(
        [{ fileId: 'file_01h455vb4pex5vsknk084sn02q' }],
        team,
        null
      ).catch((err: Error) => err)
      expect(unknown).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Invalid attachment' })
      for (const file of [onMessage, onPost, onComment, swept, nobodys]) {
        for (const sender of [team, TEAM]) {
          const refusal = await prepareAttachments([{ fileId: file.id }], sender, null).catch(
            (err: Error) => err
          )
          expect(refusal).toMatchObject({
            code: 'VALIDATION_ERROR',
            message: (unknown as Error).message,
          })
        }
      }
      expect(copied).toEqual([])

      // Its uploader may put their own file somewhere else too, with no special leave.
      const secondPost = await newPost()
      const snapshots = await setPostFiles(secondPost, [onPost.id, onMessage.id], {
        principalId: uploader,
        canAttachAnyFile: false,
      })
      expect(snapshots).toHaveLength(2)
      expect(snapshots.map((a) => a.fileId)).not.toContain(onPost.id)
      expect((await fileRow(onPost.id)).postId).toBe(firstPost)
      // And learns that their own file is gone.
      await expect(
        prepareAttachments(
          [{ fileId: swept.id }],
          { principalId: uploader, canAttachAnyFile: false },
          null
        )
      ).rejects.toMatchObject({ code: 'FILE_EXPIRED' })
    })

    it('copies a file a message carries into a new row, leaving the message its own', async () => {
      const sent = await upload({ meta: { lines: 2 } })
      const message = await messageWith([
        {
          url: `/api/storage/${sent.storageKey}?read=x`,
          name: sent.name,
          contentType: 'text/plain',
          size: 12,
          fileId: sent.id,
        },
      ])
      await testDb
        .update(files)
        .set({ messageId: message.id, attachedAt: NOW })
        .where(eq(files.id, sent.id))
      const postId = await newPost()

      const snapshots = await setPostFiles(postId, [sent.id], TEAM, ELSEWHERE)

      const original = await fileRow(sent.id)
      expect(original.storageKey).toBe(sent.storageKey)
      expect(original.messageId).toBe(message.id)
      expect(original.postId).toBeNull()
      expect(objects.has(sent.storageKey)).toBe(true)
      expect(deleted).toEqual([])

      expect(snapshots).toHaveLength(1)
      const copyId = snapshots[0]!.fileId!
      expect(copyId).not.toBe(sent.id)
      const copy = await fileRow(copyId)
      expect(copy).toMatchObject({
        postId,
        messageId: null,
        name: sent.name,
        contentType: 'text/plain',
        family: 'text',
        size: 12,
        sha256: sent.sha256,
        previewStatus: 'ready',
        meta: { lines: 2 },
      })
      expect(copy.attachedAt).toBeInstanceOf(Date)
      expect(copy.storageKey.startsWith('attachments/')).toBe(true)
      expect(objects.has(copy.storageKey)).toBe(true)
    })

    it('copies a file another post owns', async () => {
      const staged = await upload()
      const firstPost = await newPost()
      await setPostFiles(firstPost, [staged.id])
      const secondPost = await newPost()

      const snapshots = await setPostFiles(secondPost, [staged.id], TEAM, ELSEWHERE)

      expect((await fileRow(staged.id)).postId).toBe(firstPost)
      const copy = await fileRow(snapshots[0]!.fileId!)
      expect(copy.id).not.toBe(staged.id)
      expect(copy.postId).toBe(secondPost)
      expect(copy.storageKey).not.toBe((await fileRow(staged.id)).storageKey)
    })

    it('queues a preview for a copy whose original has none yet', async () => {
      const sent = await upload({ previewStatus: 'pending', attachedAt: NOW })
      const postId = await newPost()

      const snapshots = await setPostFiles(postId, [sent.id], TEAM, ELSEWHERE)

      const copyId = snapshots[0]!.fileId!
      expect((await fileRow(copyId)).previewStatus).toBe('pending')
      expect(enqueued).toEqual([
        expect.objectContaining({
          queue: 'file-preview',
          payload: { fileId: copyId },
          dedupeKey: copyId,
        }),
      ])
    })
  })

  describe('the retention sweep', () => {
    it("keeps a post's file two days on, and every key it names", async () => {
      const staged = await upload()
      const thumbKey = `${staged.storageKey}.thumb.webp`
      await testDb.update(files).set({ meta: { thumbKey } }).where(eq(files.id, staged.id))
      objects.add(thumbKey)
      const postId = await newPost()
      await setPostFiles(postId, [staged.id])
      deleted.length = 0

      const result = await sweepFileRetention({ now: later(2 * DAY) })

      const row = await fileRow(staged.id)
      expect(row.deletedAt).toBeNull()
      expect(row.postId).toBe(postId)
      for (const key of [row.storageKey, row.meta.thumbKey!]) {
        expect(key.startsWith('attachments/')).toBe(true)
        expect(objects.has(key)).toBe(true)
      }
      expect(deleted).toEqual([])
      expect(result).toMatchObject({ removed: 0, failed: 0 })
      expect((await postAttachments(postId))![0]!.fileId).toBe(staged.id)
    })

    it('is never selected by the previous build, owned or dropped', async () => {
      const kept = await upload()
      const dropped = await upload()
      const fromMessage = await upload({ attachedAt: NOW })
      const postId = await newPost()
      const snapshots = await setPostFiles(
        postId,
        [kept.id, dropped.id, fromMessage.id],
        TEAM,
        ELSEWHERE
      )
      await setPostFiles(postId, [kept.id])
      // A staged upload nobody took is what that build may remove.
      const abandoned = await upload({ createdAt: new Date(NOW.getTime() - 3 * DAY) })

      const selected = await selectedByThePreviousBuildsSweep(later(40 * DAY))

      expect(selected).toContain(abandoned.storageKey)
      expect(snapshots).toHaveLength(3)
      for (const snapshot of snapshots) {
        const row = await fileRow(snapshot.fileId!)
        expect(selected).not.toContain(row.storageKey)
        // And that build deletes only `files/` objects.
        expect(row.storageKey.startsWith('files/')).toBe(false)
      }
      // Two of the three are no longer on the post: orphans, by that build's own test.
      expect((await fileRow(dropped.id)).postId).toBeNull()
    })

    it('removes a file an update dropped from the post', async () => {
      const kept = await upload()
      const dropped = await upload()
      const postId = await newPost()
      await setPostFiles(postId, [kept.id, dropped.id])
      const droppedKey = (await fileRow(dropped.id)).storageKey
      deleted.length = 0

      const snapshots = await setPostFiles(postId, [kept.id])

      expect(snapshots.map((s) => s.fileId)).toEqual([kept.id])
      expect((await fileRow(dropped.id)).postId).toBeNull()
      expect((await fileRow(dropped.id)).deletedAt).toBeNull()
      expect(deleted).toEqual([])

      const result = await sweepFileRetention({ now: later(HOUR) })

      expect(deleted).toEqual([droppedKey])
      expect((await fileRow(dropped.id)).deletedAt).not.toBeNull()
      expect((await fileRow(kept.id)).deletedAt).toBeNull()
      expect(result).toMatchObject({ removed: 1, failed: 0 })
    })

    it('clears a post when an update sends an empty set', async () => {
      const staged = await upload()
      const postId = await newPost()
      await setPostFiles(postId, [staged.id])

      expect(await setPostFiles(postId, [])).toEqual([])

      expect(await postAttachments(postId)).toBeNull()
      expect((await fileRow(staged.id)).postId).toBeNull()
    })

    it('keeps a dropped file some post or comment still shows', async () => {
      const staged = await upload()
      const postId = await newPost()
      const commentId = await newComment(postId)
      const [snapshot] = await setPostFiles(postId, [staged.id])
      // The row lost its owner, but a comment's snapshot names it.
      await testDb.update(files).set({ postId: null }).where(eq(files.id, staged.id))
      await testDb.update(posts).set({ attachments: null }).where(eq(posts.id, postId))
      await testDb
        .update(postComments)
        .set({ attachments: [snapshot!] })
        .where(eq(postComments.id, commentId))

      const result = await sweepFileRetention({ now: later(HOUR) })

      expect((await fileRow(staged.id)).deletedAt).toBeNull()
      expect(result).toMatchObject({ removed: 0, kept: 1 })

      await testDb
        .update(postComments)
        .set({ attachments: null })
        .where(eq(postComments.id, commentId))
      await testDb
        .update(posts)
        .set({ attachments: [snapshot!] })
        .where(eq(posts.id, postId))
      expect(await sweepFileRetention({ now: later(HOUR) })).toMatchObject({ removed: 0, kept: 1 })
    })

    it('keeps the files of a soft-deleted post and comment', async () => {
      const onPost = await upload()
      const onComment = await upload()
      const postId = await newPost()
      const commentId = await newComment(postId)
      await setPostFiles(postId, [onPost.id])
      await setCommentFiles(commentId, [onComment.id])
      deleted.length = 0
      await testDb.update(posts).set({ deletedAt: NOW }).where(eq(posts.id, postId))
      await testDb
        .update(postComments)
        .set({ deletedAt: NOW })
        .where(eq(postComments.id, commentId))

      const result = await sweepFileRetention({ now: later(60 * DAY) })

      expect((await fileRow(onPost.id)).deletedAt).toBeNull()
      expect((await fileRow(onComment.id)).deletedAt).toBeNull()
      expect(deleted).toEqual([])
      expect(result).toMatchObject({ removed: 0 })
    })

    it('removes the files of a post deleted for good, and of its comments', async () => {
      const onPost = await upload()
      const onComment = await upload()
      const postId = await newPost()
      const commentId = await newComment(postId)
      await setPostFiles(postId, [onPost.id])
      await setCommentFiles(commentId, [onComment.id])
      const keys = [(await fileRow(onPost.id)).storageKey, (await fileRow(onComment.id)).storageKey]
      deleted.length = 0

      await testDb.delete(posts).where(eq(posts.id, postId))

      expect((await fileRow(onPost.id)).postId).toBeNull()
      expect((await fileRow(onComment.id)).commentId).toBeNull()

      const result = await sweepFileRetention({ now: later(HOUR) })

      expect(deleted.sort()).toEqual(keys.sort())
      expect((await fileRow(onPost.id)).deletedAt).not.toBeNull()
      expect((await fileRow(onComment.id)).deletedAt).not.toBeNull()
      expect(result).toMatchObject({ removed: 2, failed: 0 })
    })

    it('removes the file of a comment deleted for good', async () => {
      const staged = await upload()
      const postId = await newPost()
      const commentId = await newComment(postId)
      await setCommentFiles(commentId, [staged.id])
      const key = (await fileRow(staged.id)).storageKey
      deleted.length = 0

      await testDb.delete(postComments).where(eq(postComments.id, commentId))
      await sweepFileRetention({ now: later(HOUR) })

      expect(deleted).toEqual([key])
    })
  })

  describe('races with the sweep', () => {
    it('refuses a staged file the sweep claimed after it was read', async () => {
      const staged = await upload()
      const postId = await newPost()
      const prepared = await prepareAttachments([{ fileId: staged.id }], TEAM, { postId })
      // The sweep claims it between the read and the post's write.
      await testDb.update(files).set({ deletedAt: NOW }).where(eq(files.id, staged.id))

      await expect(
        guardedTestDb.transaction((tx) => attachFilesToPost(tx, prepared, postId))
      ).rejects.toMatchObject({ code: 'FILE_EXPIRED' })

      // The copies made for it are deleted; the staged object is the sweep's.
      expect([...objects].some((k) => k.startsWith('attachments/'))).toBe(false)
      expect(objects.has(staged.storageKey)).toBe(true)

      const row = await fileRow(staged.id)
      expect(row.storageKey).toBe(staged.storageKey)
      expect(row.postId).toBeNull()
      expect(row.attachedAt).toBeNull()
      expect(await postAttachments(postId)).toBeNull()
    })

    it('refuses a file the sweep already removed', async () => {
      const staged = await upload({ deletedAt: NOW })

      await expect(prepareAttachments([{ fileId: staged.id }], TEAM, null)).rejects.toMatchObject({
        code: 'FILE_EXPIRED',
      })
    })

    it('says the file is gone when its object went missing mid-copy', async () => {
      const staged = await upload()
      objects.delete(staged.storageKey)

      await expect(prepareAttachments([{ fileId: staged.id }], TEAM, null)).rejects.toMatchObject({
        code: 'FILE_EXPIRED',
      })
    })

    it('leaves a staged file alone when a post takes it after the sweep listed it', async () => {
      const old = new Date(NOW.getTime() - 2 * DAY)
      const first = await upload({ createdAt: old })
      const second = await upload({ createdAt: old })
      const postId = await newPost()
      // The sweep listed both; while it deletes the first, a post takes the second.
      duringNextDelete = async () => {
        await setPostFiles(postId, [second.id])
      }

      const result = await sweepFileRetention({ now: NOW })

      expect((await fileRow(first.id)).deletedAt).toEqual(NOW)
      const taken = await fileRow(second.id)
      expect(taken.deletedAt).toBeNull()
      expect(taken.postId).toBe(postId)
      expect(objects.has(taken.storageKey)).toBe(true)
      expect(result).toMatchObject({ removed: 1, kept: 1 })
    })

    it('keeps a dropped file a post takes back after the sweep listed it', async () => {
      const first = await upload()
      const second = await upload()
      const postId = await newPost()
      await setPostFiles(postId, [first.id, second.id])
      await setPostFiles(postId, [])
      deleted.length = 0
      const otherPost = await newPost()
      // While the sweep deletes the first, another post is given the second row.
      duringNextDelete = async () => {
        await testDb.update(files).set({ postId: otherPost }).where(eq(files.id, second.id))
      }

      const result = await sweepFileRetention({ now: later(HOUR) })

      expect((await fileRow(second.id)).deletedAt).toBeNull()
      expect(deleted).toHaveLength(1)
      expect(result).toMatchObject({ removed: 1, kept: 1 })
    })
  })

  describe('a message that already names the staged file', () => {
    it('keeps the staged objects, so the link the message stored still works', async () => {
      const staged = await upload()
      const other = await upload()
      // A message carries the file by its staged URL, and no build re-points it:
      // an older replica mid-deploy, or a storage that cannot mint a link.
      const atts = await resolveAttachments(
        [{ fileId: staged.id, url: '', name: '', contentType: '', size: 0 }],
        TEAM
      )
      const message = await messageWith(atts)
      const postId = await newPost()

      await setPostFiles(postId, [staged.id, other.id])

      // The post has its copy; the message's object is left where it was.
      const row = await fileRow(staged.id)
      expect(row.postId).toBe(postId)
      expect(objects.has(row.storageKey)).toBe(true)
      expect(objects.has(staged.storageKey)).toBe(true)
      // A file no message names is cleaned up as usual.
      expect(deleted).toEqual([other.storageKey])

      // The link runs with no way to mint a URL: the message keeps the one it has.
      noLinks = true
      await linkFilesToMessage(testDb, atts, message.id)
      const [after] = await testDb
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.id, message.id))
      expect(after!.attachments![0]!.url).toBe(atts[0]!.url)
      expect(after!.attachments![0]!.url).toContain(staged.storageKey)
      expect(objects.has(staged.storageKey)).toBe(true)
    })
  })

  describe('a message sent with a file a post took in the meantime', () => {
    it('points the message at where the file now is', async () => {
      const staged = await upload()
      // The send read the row while it was staged...
      const atts = await resolveAttachments(
        [{ fileId: staged.id, url: '', name: '', contentType: '', size: 0 }],
        TEAM
      )
      expect(atts[0]!.url).toContain(staged.storageKey)
      // ...a post took it...
      const postId = await newPost()
      await setPostFiles(postId, [staged.id])
      const message = await messageWith(atts)

      // ...and then the send linked it.
      await linkFilesToMessage(testDb, atts, message.id)

      const row = await fileRow(staged.id)
      const [after] = await testDb
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.id, message.id))
      expect(after!.attachments![0]!.url).toBe(`/api/storage/${row.storageKey}?read=fresh`)
      expect(row.postId).toBe(postId)
      expect(row.messageId).toBeNull()
    })
  })
})
