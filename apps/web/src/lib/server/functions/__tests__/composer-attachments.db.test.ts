// @vitest-environment node
/**
 * Files from the portal and widget composers: the server functions behind
 * them take `attachments` for a signed-in person's own uploads, refuse an
 * anonymous visitor and someone else's file, and answer every attachment
 * refusal as a value the composer can word. Real Postgres, rolled back per
 * test; the object store is an in-memory map.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type FileId,
  type PostCommentId,
  type PostId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  files,
  postComments,
  postStatuses,
  posts,
  principal,
  settings,
  user,
  type BoardAccess,
} from '@/lib/server/db'
import { DEFAULT_PORTAL_CONFIG } from '@/lib/server/domains/settings/settings.types'
import type { AuthContext } from '../auth-helpers'

const effects = vi.hoisted(() => ({
  headers: new Headers(),
  moderation: {} as Record<string, unknown>,
}))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-start', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start')>()),
  createServerOnlyFn: <T>(fn: T) => fn,
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => effects.headers }))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  findSettingsCached: async () => testDb.query.settings.findFirst(),
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getPortalConfig: async () => {
    const row = await testDb.query.settings.findFirst()
    const config = { ...DEFAULT_PORTAL_CONFIG, ...JSON.parse(row!.portalConfig!) }
    return {
      ...config,
      moderationDefault: { ...config.moderationDefault, ...effects.moderation },
    }
  },
}))
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async () => ({ inserted: true, jobId: 'job_x' })),
}))
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => undefined }))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generatePostEmbedding: async () => undefined,
}))

const bucket = new Map<string, { bytes: Uint8Array; contentType: string }>()
vi.mock('@/lib/server/storage/s3', async (original) => {
  const actual = await original<typeof import('@/lib/server/storage/s3')>()
  return {
    ...actual,
    uploadObject: vi.fn(async (key: string, body: Uint8Array, contentType: string) => {
      bucket.set(key, { bytes: new Uint8Array(body), contentType })
      return `/api/storage/${key}`
    }),
    copyObject: vi.fn(async (from: string, to: string) => {
      const object = bucket.get(from)
      if (!object) throw new actual.StorageObjectMissingError(from)
      bucket.set(to, object)
    }),
    deleteObject: vi.fn(async (key: string) => {
      bucket.delete(key)
    }),
  }
})

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id, commentId: files.commentId }).from(files).limit(0)
  },
})

const open: BoardAccess = {
  view: 'anonymous',
  submit: 'anonymous',
  vote: 'anonymous',
  comment: 'anonymous',
  segments: { view: [], submit: [], vote: [], comment: [] },
  moderation: { anonPosts: 'inherit', signedPosts: 'inherit', comments: 'inherit' },
}

/** A real one-pixel PNG: storing a file reads what it is from its bytes. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
)

let boardId: BoardId
let workspace: AuthContext['settings']

async function seedPerson(type: 'user' | 'anonymous', role: 'user' | 'admin' = 'user') {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: userId, name: 'Riley', email: `riley+${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type, displayName: 'Riley', createdAt: new Date() })
  const auth: AuthContext = {
    settings: workspace,
    user: { id: userId, name: 'Riley', email: `riley+${userId}@example.com`, image: null },
    principal: { id: principalId, role, type },
    permissions: [],
    scope: 'portal',
  } as AuthContext
  return auth
}

async function upload(by: AuthContext, name: string, body: Uint8Array | string = 'log') {
  const { storeFile } = await import('@/lib/server/domains/files/files.service')
  const row = await storeFile({
    bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body,
    name,
    source: 'portal',
    uploadedById: by.principal.id,
    unverifiedSender: by.principal.type !== 'user',
  })
  return row.id as FileId
}

async function newPost(by: AuthContext): Promise<PostId> {
  const id = createId('post') as PostId
  await testDb
    .insert(posts)
    .values({ id, boardId, title: 'Dark mode', content: 'Please', principalId: by.principal.id })
  return id
}

/** Turn on the hold for images (and videos) in the settings row the author edits read. */
async function holdImages() {
  const stored = (await testDb.query.settings.findFirst())!
  const config = JSON.parse(stored.portalConfig!)
  await testDb
    .update(settings)
    .set({
      portalConfig: JSON.stringify({
        ...config,
        moderationDefault: { ...config.moderationDefault, holdImages: true },
      }),
    })
    .where(eq(settings.id, stored.id))
  effects.moderation = { holdImages: true }
}

/** The start of a real MP4: storing a file reads what it is from its bytes. */
const MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x08, 0x66, 0x72, 0x65, 0x65,
])

const postState = async (id: PostId) =>
  (await testDb.select({ state: posts.moderationState }).from(posts).where(eq(posts.id, id)))[0]
    ?.state

const fileRow = async (id: FileId) => (await testDb.select().from(files).where(eq(files.id, id)))[0]

// Outside the skip below: in CI a database that is missing, or lacks the
// columns, fails here instead of quietly skipping every test in this file.
it.skipIf(!process.env.CI && !fixture.available)(
  'runs against a database that has the attachment columns',
  () => {
    expect(fixture.available).toBe(true)
  }
)

describe.skipIf(!fixture.available)('attachments from the portal and widget composers', () => {
  beforeEach(async () => {
    await fixture.begin()
    bucket.clear()
    effects.moderation = {}
    const portalConfig = JSON.stringify({
      ...DEFAULT_PORTAL_CONFIG,
      features: { ...DEFAULT_PORTAL_CONFIG.features, anonymousInteraction: true },
    })
    const existing = await testDb.query.settings.findFirst()
    if (existing) {
      await testDb.update(settings).set({ portalConfig }).where(eq(settings.id, existing.id))
    } else {
      await testDb.insert(settings).values({
        name: 'Acme',
        slug: `acme-${createId('user')}`,
        createdAt: new Date(),
        portalConfig,
      })
    }
    const row = (await testDb.query.settings.findFirst())!
    workspace = { id: row.id, slug: row.slug, name: row.name, logoKey: null }
    boardId = createId('board') as BoardId
    await testDb
      .insert(boards)
      .values({ id: boardId, name: 'Ideas', slug: `ideas-${boardId}`, access: open })
    await testDb
      .insert(postStatuses)
      .values({ name: 'Open', slug: 'open', isDefault: true })
      .onConflictDoNothing()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('a signed-in person attaches their own upload to a new comment', async () => {
    const person = await seedPerson('user')
    const postId = await newPost(person)
    const fileId = await upload(person, 'log.txt')
    const { runCreateComment } = await import('../comments')

    const result = await runCreateComment(person, {
      postId,
      content: 'See the log',
      attachments: [{ fileId }],
    })

    expect(result).not.toHaveProperty('ok', false)
    const { comment } = result as { comment: { id: string; attachments: unknown[] } }
    expect(comment.attachments).toEqual([
      expect.objectContaining({
        fileId,
        name: 'log.txt',
        url: expect.stringContaining(`/api/files/comment/${comment.id}/${fileId}`),
      }),
    ])
    expect((await fileRow(fileId))?.commentId).toBe(comment.id)
  })

  it('an anonymous visitor is refused, as a value, and nothing is written', async () => {
    const visitor = await seedPerson('anonymous')
    const postId = await newPost(await seedPerson('user'))
    const fileId = await upload(visitor, 'log.txt')
    const { runCreateComment } = await import('../comments')
    const { runCreatePublicPost } = await import('../public-posts')

    await expect(
      runCreateComment(visitor, { postId, content: 'Mine', attachments: [{ fileId }] })
    ).resolves.toMatchObject({ ok: false, code: 'ATTACHMENTS_SIGN_IN' })
    await expect(
      runCreatePublicPost(visitor, {
        boardId,
        title: 'Mine',
        content: '',
        attachments: [{ fileId }],
      })
    ).resolves.toMatchObject({ ok: false, code: 'ATTACHMENTS_SIGN_IN' })

    const written = await testDb
      .select({ id: postComments.id })
      .from(postComments)
      .where(eq(postComments.principalId, visitor.principal.id))
    expect(written).toHaveLength(0)
    expect((await fileRow(fileId))?.commentId).toBeNull()
  })

  it("refuses someone else's upload, a removed file and too many files, each as its own code", async () => {
    const person = await seedPerson('user')
    const other = await seedPerson('user')
    const postId = await newPost(person)
    const { runCreateComment } = await import('../comments')

    const theirs = await upload(other, 'theirs.txt')
    await expect(
      runCreateComment(person, { postId, content: 'x', attachments: [{ fileId: theirs }] })
    ).resolves.toMatchObject({ ok: false, code: 'ATTACHMENT_INVALID' })

    const gone = await upload(person, 'gone.txt')
    await testDb.update(files).set({ deletedAt: new Date() }).where(eq(files.id, gone))
    await expect(
      runCreateComment(person, { postId, content: 'x', attachments: [{ fileId: gone }] })
    ).resolves.toMatchObject({ ok: false, code: 'FILE_EXPIRED' })

    const many = await Promise.all(
      Array.from({ length: 11 }, (_, i) => upload(person, `f${i}.txt`))
    )
    await expect(
      runCreateComment(person, {
        postId,
        content: 'x',
        attachments: many.map((fileId) => ({ fileId })),
      })
    ).resolves.toMatchObject({ ok: false, code: 'TOO_MANY_ATTACHMENTS' })

    const written = await testDb
      .select({ id: postComments.id })
      .from(postComments)
      .where(eq(postComments.postId, postId))
    expect(written).toHaveLength(0)
  })

  it('a signed-in person submits a post with a file', async () => {
    const person = await seedPerson('user')
    const fileId = await upload(person, 'log.txt')
    const { runCreatePublicPost } = await import('../public-posts')

    const result = await runCreatePublicPost(person, {
      boardId,
      title: 'Crash on save',
      content: '',
      attachments: [{ fileId }],
    })

    const post = result as { id: PostId; attachments: Array<{ fileId: string; url: string }> }
    expect(post.attachments).toEqual([
      expect.objectContaining({
        fileId,
        url: expect.stringContaining(`/api/files/post/${post.id}/${fileId}`),
      }),
    ])
    expect((await fileRow(fileId))?.postId).toBe(post.id)
  })

  it('the author edits a post: keeps a file, adds one, drops one', async () => {
    const person = await seedPerson('user')
    const { runCreatePublicPost, runUserEditPost } = await import('../public-posts')
    const keep = await upload(person, 'keep.txt')
    const drop = await upload(person, 'drop.txt')
    const created = (await runCreatePublicPost(person, {
      boardId,
      title: 'Crash',
      content: '',
      attachments: [{ fileId: keep }, { fileId: drop }],
    })) as { id: PostId }
    const added = await upload(person, 'added.txt')

    const edited = await runUserEditPost(person, {
      postId: created.id,
      title: 'Crash on save',
      content: 'More',
      attachments: [{ fileId: keep }, { fileId: added }],
    })

    expect(
      (edited as { attachments: Array<{ fileId: string }> }).attachments.map((a) => a.fileId)
    ).toEqual([keep, added])
    expect((await fileRow(drop))?.postId).toBeNull()

    // Omitted leaves the files alone.
    const again = await runUserEditPost(person, {
      postId: created.id,
      title: 'Crash on save!',
      content: 'More',
    })
    expect((again as { attachments: unknown[] }).attachments).toHaveLength(2)
  })

  it('holds a published post again when its author edits an image onto it and images are held', async () => {
    const person = await seedPerson('user')
    const { runCreatePublicPost, runUserEditPost } = await import('../public-posts')
    const created = (await runCreatePublicPost(person, {
      boardId,
      title: 'Crash',
      content: '',
    })) as { id: PostId }
    expect(await postState(created.id)).toBe('published')
    await holdImages()
    const image = await upload(person, 'shot.png', PNG)

    await runUserEditPost(person, {
      postId: created.id,
      title: 'Crash',
      content: '',
      attachments: [{ fileId: image }],
    })

    expect(await postState(created.id)).toBe('pending')
  })

  it('holds a published post again when its author edits a video onto it', async () => {
    const person = await seedPerson('user')
    const { runCreatePublicPost, runUserEditPost } = await import('../public-posts')
    const created = (await runCreatePublicPost(person, {
      boardId,
      title: 'Crash',
      content: '',
    })) as { id: PostId }
    expect(await postState(created.id)).toBe('published')
    await holdImages()
    const video = await upload(person, 'repro.mp4', MP4)
    expect((await fileRow(video))?.family).toBe('video')

    await runUserEditPost(person, {
      postId: created.id,
      title: 'Crash',
      content: '',
      attachments: [{ fileId: video }],
    })

    expect(await postState(created.id)).toBe('pending')
  })

  it('holds a published comment again when its author edits an image onto it', async () => {
    const person = await seedPerson('user')
    const postId = await newPost(person)
    const { runCreateComment, runUserEditComment } = await import('../comments')
    const created = (await runCreateComment(person, { postId, content: 'Logs' })) as {
      comment: { id: PostCommentId }
    }
    const commentState = async () =>
      (
        await testDb
          .select({ state: postComments.moderationState })
          .from(postComments)
          .where(eq(postComments.id, created.comment.id))
      )[0]?.state
    expect(await commentState()).toBe('published')
    await holdImages()
    const image = await upload(person, 'shot.png', PNG)

    await runUserEditComment(person, {
      commentId: created.comment.id,
      content: 'Logs',
      attachments: [{ fileId: image }],
    })

    expect(await commentState()).toBe('pending')
  })

  it("someone else cannot edit a person's post or comment, or put files on them", async () => {
    const author = await seedPerson('user')
    const other = await seedPerson('user')
    const { runCreatePublicPost, runUserEditPost } = await import('../public-posts')
    const { runCreateComment, runUserEditComment } = await import('../comments')
    const post = (await runCreatePublicPost(author, {
      boardId,
      title: 'Crash',
      content: '',
    })) as { id: PostId }
    const comment = (await runCreateComment(author, { postId: post.id, content: 'Logs' })) as {
      comment: { id: PostCommentId }
    }
    const theirs = await upload(other, 'theirs.txt')

    await expect(
      runUserEditPost(other, {
        postId: post.id,
        title: 'Taken over',
        content: '',
        attachments: [{ fileId: theirs }],
      })
    ).rejects.toMatchObject({ code: 'EDIT_NOT_ALLOWED' })
    await expect(
      runUserEditComment(other, {
        commentId: comment.comment.id,
        content: 'Taken over',
        attachments: [{ fileId: theirs }],
      })
    ).rejects.toMatchObject({ code: 'EDIT_NOT_ALLOWED' })

    const [postRow] = await testDb
      .select({ title: posts.title })
      .from(posts)
      .where(eq(posts.id, post.id))
    expect(postRow?.title).toBe('Crash')
    const [commentRow] = await testDb
      .select({ content: postComments.content })
      .from(postComments)
      .where(eq(postComments.id, comment.comment.id))
    expect(commentRow?.content).toBe('Logs')
    expect(await fileRow(theirs)).toMatchObject({ postId: null, commentId: null })
  })

  it("an edit refuses someone else's file as a value and changes nothing", async () => {
    const person = await seedPerson('user')
    const other = await seedPerson('user')
    const { runCreatePublicPost, runUserEditPost } = await import('../public-posts')
    const created = (await runCreatePublicPost(person, {
      boardId,
      title: 'Crash',
      content: '',
    })) as { id: PostId }
    const theirs = await upload(other, 'theirs.txt')

    await expect(
      runUserEditPost(person, {
        postId: created.id,
        title: 'Changed',
        content: '',
        attachments: [{ fileId: theirs }],
      })
    ).resolves.toMatchObject({ ok: false, code: 'ATTACHMENT_INVALID' })
    const [row] = await testDb
      .select({ title: posts.title })
      .from(posts)
      .where(eq(posts.id, created.id))
    expect(row?.title).toBe('Crash')
  })

  it('the author edits a comment: keeps a file, drops one, and [] clears', async () => {
    const person = await seedPerson('user')
    const postId = await newPost(person)
    const { runCreateComment, runUserEditComment } = await import('../comments')
    const keep = await upload(person, 'keep.txt')
    const drop = await upload(person, 'drop.txt')
    const created = (await runCreateComment(person, {
      postId,
      content: 'Logs',
      attachments: [{ fileId: keep }, { fileId: drop }],
    })) as { comment: { id: PostCommentId } }

    const edited = await runUserEditComment(person, {
      commentId: created.comment.id,
      content: 'Logs, one',
      attachments: [{ fileId: keep }],
    })
    expect((edited as { attachments: Array<{ fileId: string }> }).attachments).toEqual([
      expect.objectContaining({ fileId: keep }),
    ])
    expect((await fileRow(drop))?.commentId).toBeNull()

    const cleared = await runUserEditComment(person, {
      commentId: created.comment.id,
      content: 'No logs',
      attachments: [],
    })
    expect((cleared as { attachments: unknown[] }).attachments).toEqual([])
  })
})
