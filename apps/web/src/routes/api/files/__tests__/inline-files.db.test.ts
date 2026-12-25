/**
 * Uploaded files named inside content: an image (or video) whose src is a
 * staged upload is copied into the resource's public content prefix and the
 * src rewritten; anything else that names an uploaded file is refused with a
 * message that names the fix, before any file is re-keyed or copied.
 *
 * Real Postgres (rolled back per test), real API keys, the real v1 route
 * handlers and services. The object store is an in-memory map.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type FileId,
  type PostId,
  type PostStatusId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  files,
  postComments,
  posts,
  postStatuses,
  principal,
  user,
} from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { TiptapContent } from '@/lib/shared/db-types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))
vi.mock('@/lib/server/domains/teams', () => ({ addPrincipalToDefaultTeam: vi.fn() }))
vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}))
/** The configuration; a test may move uploads onto a user-content origin. */
const settings = vi.hoisted(() => ({
  config: {
    s3Bucket: 'env-bucket',
    s3Region: 'env-region',
    s3AccessKeyId: 'env-access-key',
    s3SecretAccessKey: 'fixture-secret',
    s3ForcePathStyle: true,
    s3Proxy: false,
    s3PublicUrl: undefined,
    baseUrl: 'https://example.com',
    userContentUrl: undefined as string | undefined,
  },
}))
vi.mock('@/lib/server/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    config: settings.config,
    getBaseUrl: () => 'https://example.com',
  }
})
/** Overrides of the workspace's moderation defaults, per test. */
const moderation = vi.hoisted(() => ({}) as { holdImages?: boolean })
/** Makes the main-language read fail, to fail a changelog write after its body is checked. */
const languageRead = vi.hoisted(() => ({ fails: false }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_PORTAL_CONFIG } = await import('@/lib/server/domains/settings/settings.types')
  return {
    ...actual,
    getPortalConfig: async () => ({
      ...DEFAULT_PORTAL_CONFIG,
      moderationDefault: { ...DEFAULT_PORTAL_CONFIG.moderationDefault, ...moderation },
    }),
    getMainLanguage: async () => {
      if (languageRead.fails) throw new Error('settings unavailable')
      return 'en'
    },
  }
})
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getSupportedLanguages: async () => ({ defaultLanguage: 'en', extra: ['fr'] }),
}))
vi.mock('@/lib/server/events/process', () => ({ processEvent: async () => undefined }))
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async () => ({ inserted: true, jobId: 'job_x' })),
}))
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => undefined }))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generatePostEmbedding: async () => undefined,
  generateArticleEmbedding: async () => undefined,
}))

/** The bucket: key -> bytes and stored type. */
const bucket = new Map<string, { bytes: Uint8Array; contentType: string }>()
const copies: Array<{ from: string; to: string }> = []
vi.mock('@/lib/server/storage/s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/storage/s3')>()
  return {
    ...actual,
    uploadObject: vi.fn(async (key: string, body: Uint8Array | Buffer, contentType: string) => {
      bucket.set(key, { bytes: new Uint8Array(body), contentType })
      return `/api/storage/${key}`
    }),
    copyObject: vi.fn(async (from: string, to: string) => {
      const object = bucket.get(from)
      if (!object) throw new actual.StorageObjectMissingError(from)
      bucket.set(to, object)
      copies.push({ from, to })
    }),
    deleteObject: vi.fn(async (key: string) => {
      bucket.delete(key)
    }),
    getS3Object: vi.fn(async (key: string) => {
      const object = bucket.get(key)
      if (!object) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' })
      return {
        body: new Blob([object.bytes as BlobPart]).stream(),
        contentType: object.contentType,
        contentLength: object.bytes.byteLength,
      }
    }),
    generatePresignedGetUrl: vi.fn(
      async (key: string) => `https://bucket.example.com/${key}?signed=1`
    ),
  }
})

const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
const { sweepFileRetention } = await import('@/lib/server/domains/files/files.retention')
const { promoteInlineFiles } = await import('@/lib/server/domains/files/files.inline')
const { createChangelog } = await import('@/lib/server/domains/changelog/changelog.service')
const { createArticle } =
  await import('@/lib/server/domains/help-center/help-center.article.service')
const { handleStorageGet } = await import('../../storage/$')
const { Route: FilesRoute } = await import('../../v1/files/index')
const { Route: PostsRoute } = await import('../../v1/posts/index')
const { Route: PostRoute } = await import('../../v1/posts/$postId')
const { Route: PostCommentsRoute } = await import('../../v1/posts/$postId.comments')
const { Route: CommentRoute } = await import('../../v1/comments/$commentId')

type Handler = (args: { request: Request; params: Record<string, string> }) => Promise<Response>
const handlers = (route: unknown) =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id, postId: files.postId }).from(files).limit(0)
  },
})

const DAY = 86_400_000
const ORIGIN = 'https://example.com'
/** A 1x1 PNG. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
)

let adminToken = ''
let adminPrincipalId: PrincipalId
let board: BoardId
let open: PostStatusId
let done: PostStatusId

async function seedUser(role: 'admin' | 'member' | 'user') {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Mate', email: `${userId}@acme.test` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return { userId, principalId }
}

const json = (token: string) => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${token}`,
})

/** Upload through POST /v1/files; returns the file id and the link the API gave back. */
async function upload(name: string, body: Uint8Array | string, token = adminToken) {
  const res = await handlers(FilesRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: (typeof body === 'string' ? new TextEncoder().encode(body) : body) as BodyInit,
    }),
    params: {},
  })
  expect(res.status).toBe(201)
  const { data } = (await res.json()) as { data: { fileId: FileId; url: string } }
  expect(data.url).toContain('/api/storage/files/')
  return data
}

type Answer<T> = { status: number; data: T; error?: { code: string; message: string } }
async function answer<T>(res: Response): Promise<Answer<T>> {
  const body = (await res.json()) as { data: T; error?: Answer<T>['error'] }
  return { status: res.status, data: body.data, error: body.error }
}

function createPostVia(body: Record<string, unknown>) {
  return handlers(PostsRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/posts`, {
      method: 'POST',
      headers: json(adminToken),
      body: JSON.stringify({ boardId: board, title: 'Crash on start', ...body }),
    }),
    params: {},
  }).then((r) => answer<{ id: PostId; content: string }>(r))
}

function patchPost(postId: string, body: Record<string, unknown>) {
  return handlers(PostRoute).PATCH!({
    request: new Request(`${ORIGIN}/api/v1/posts/${postId}`, {
      method: 'PATCH',
      headers: json(adminToken),
      body: JSON.stringify(body),
    }),
    params: { postId },
  }).then((r) => answer<{ id: PostId }>(r))
}

function createCommentVia(postId: string, body: Record<string, unknown>) {
  return handlers(PostCommentsRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/posts/${postId}/comments`, {
      method: 'POST',
      headers: json(adminToken),
      body: JSON.stringify(body),
    }),
    params: { postId },
  }).then((r) => answer<{ id: string }>(r))
}

function patchComment(commentId: string, body: Record<string, unknown>) {
  return handlers(CommentRoute).PATCH!({
    request: new Request(`${ORIGIN}/api/v1/comments/${commentId}`, {
      method: 'PATCH',
      headers: json(adminToken),
      body: JSON.stringify(body),
    }),
    params: { commentId },
  }).then((r) => answer<{ id: string }>(r))
}

async function storedPost(id: string) {
  const [row] = await testDb
    .select()
    .from(posts)
    .where(eq(posts.id, id as PostId))
  return row!
}

async function fileRow(id: string) {
  const [row] = await testDb
    .select()
    .from(files)
    .where(eq(files.id, id as FileId))
  return row
}

/** Who an upload was made by: the API key's principal. */
async function uploaderOf(id: FileId) {
  const row = await fileRow(id)
  expect(row!.uploadedById).toBeTruthy()
  return row!.uploadedById as PrincipalId
}

/** Every src and href in a document. */
function urlsIn(doc: unknown): string[] {
  const out: string[] = []
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const n = node as {
      attrs?: { src?: unknown }
      marks?: Array<{ attrs?: { href?: unknown } }>
      content?: unknown[]
    }
    if (typeof n.attrs?.src === 'string') out.push(n.attrs.src)
    for (const m of n.marks ?? []) if (typeof m.attrs?.href === 'string') out.push(m.attrs.href)
    n.content?.forEach(walk)
  }
  walk(doc)
  return out
}

function imageDoc(src: string, type = 'image'): TiptapContent {
  return {
    type: 'doc',
    content: [{ type, attrs: { src, alt: 'shot' } }],
  } as TiptapContent
}

beforeEach(async () => {
  await fixture.begin()
  delete moderation.holdImages
  languageRead.fails = false
  settings.config.userContentUrl = undefined
  bucket.clear()
  copies.length = 0
  board = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id: board, name: 'Feedback', slug: String(board), access: DEFAULT_BOARD_ACCESS })
  open = createId('post_status') as PostStatusId
  await testDb
    .insert(postStatuses)
    .values({ id: open, name: 'Open', slug: `open-${open}`, isDefault: true })
  done = createId('post_status') as PostStatusId
  await testDb
    .insert(postStatuses)
    .values({ id: done, name: 'Done', slug: `done-${done}`, category: 'complete' })
  const admin = await seedUser('admin')
  adminPrincipalId = admin.principalId
  adminToken = (
    await createApiKey(
      { name: 'Admin', scopes: ['read:feedback', 'write:feedback'] } as never,
      admin.principalId
    )
  ).plainTextKey
})
afterEach(async () => {
  vi.useRealTimers()
  await fixture.rollback()
})
afterAll(() => fixture.close())

// Outside the skip below: in CI a database that is missing, or lacks the
// columns, fails here instead of quietly skipping every test in this file.
it.skipIf(!process.env.CI && !fixture.available)(
  'runs against a database that has the attachment columns',
  () => {
    expect(fixture.available).toBe(true)
  }
)

describe.skipIf(!fixture.available)('uploaded files named inside content', () => {
  it("keeps the reporter's image: promoted on create, still served after the sweep at +2 days", async () => {
    const shot = await upload('shot.png', PNG)
    const created = await createPostVia({ content: `It crashed:\n\n![shot](${shot.url})` })
    expect(created.status).toBe(201)

    const row = await storedPost(created.data.id)
    const [src] = urlsIn(row.contentJson)
    expect(src).toMatch(/^\/api\/storage\/post-images\//)
    expect(row.content).not.toContain('/api/storage/files/')
    expect(row.content).toContain(src)
    expect(created.data.content).not.toContain('/api/storage/files/')

    const stagedKey = (await fileRow(shot.fileId))!.storageKey
    await sweepFileRetention({ now: new Date(Date.now() + 2 * DAY) })
    // The upload itself was never attached: the sweep takes it as before.
    expect((await fileRow(shot.fileId))!.deletedAt).not.toBeNull()
    expect(bucket.has(stagedKey)).toBe(false)
    // The copy the post shows is untouched, and the storage route serves it.
    const key = src!.slice('/api/storage/'.length)
    expect(bucket.get(key)?.contentType).toBe('image/png')
    const res = await handleStorageGet({ request: new Request(new URL(src!, ORIGIN)) })
    expect([200, 302]).toContain(res.status)
  })

  it("refuses the reporter's .txt link with the attachments hint, copying nothing", async () => {
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const created = await createPostVia({ content: `Logs: [diagnostics](${diag.url})` })
    expect(created.status).toBe(400)
    expect(created.error?.message).toContain(diag.fileId)
    expect(created.error?.message).toContain('attachments: [{ fileId }]')
    expect(copies).toEqual([])
    expect(await testDb.select().from(posts).where(eq(posts.boardId, board))).toEqual([])
  })

  it('refuses a link before any attachment is re-keyed or copied', async () => {
    const shot = await upload('shot.png', PNG)
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const created = await createPostVia({
      content: `See [the log](${diag.url}) and ![shot](${shot.url})`,
      attachments: [{ fileId: diag.fileId }],
    })
    expect(created.status).toBe(400)
    expect(copies).toEqual([])
    expect((await fileRow(diag.fileId))!.storageKey).toMatch(/^files\//)
    expect((await fileRow(diag.fileId))!.attachedAt).toBeNull()
  })

  it('refuses a bare pasted link to an uploaded file', async () => {
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const absolute = new URL(diag.url, ORIGIN).toString()
    const created = await createPostVia({ content: `Logs at ${absolute}` })
    expect(created.status).toBe(400)
    expect(created.error?.message).toContain('attachments: [{ fileId }]')
  })

  it('refuses a link to a file a post already owns', async () => {
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const first = await createPostVia({ content: 'one', attachments: [{ fileId: diag.fileId }] })
    expect(first.status).toBe(201)
    const owned = (await fileRow(diag.fileId))!.storageKey
    expect(owned).toMatch(/^attachments\//)
    const second = await createPostVia({ content: `[log](/api/storage/${owned})` })
    expect(second.status).toBe(400)
    expect(second.error?.message).toContain('attachments: [{ fileId }]')
  })

  it('refuses an image that is not an image, naming the fix', async () => {
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const created = await createPostVia({ content: `![log](${diag.url})` })
    expect(created.status).toBe(400)
    expect(created.error?.message).toContain(`Image ${diag.fileId} can't be shown inline`)
    // An API key can't use the editor's upload route: the fix is to attach it.
    expect(created.error?.message).toContain('attachments: [{ fileId }]')
    expect(created.error?.message).not.toContain('/api/upload/image')
    expect(copies).toEqual([])
  })

  it('refuses an image over the inline image cap', async () => {
    const shot = await upload('shot.png', PNG)
    await testDb
      .update(files)
      .set({ size: 6 * 1024 * 1024 })
      .where(eq(files.id, shot.fileId))
    const created = await createPostVia({ content: `![shot](${shot.url})` })
    expect(created.status).toBe(400)
    expect(created.error?.message).toContain(shot.fileId)
    expect(created.error?.message).toMatch(/5 MB/)
  })

  it('refuses an image whose upload has expired or never existed', async () => {
    const shot = await upload('shot.png', PNG)
    await testDb.update(files).set({ deletedAt: new Date() }).where(eq(files.id, shot.fileId))
    const expired = await createPostVia({ content: `![shot](${shot.url})` })
    expect(expired.status).toBe(400)
    expect(expired.error?.message).toContain(shot.fileId)

    const unknown = await createPostVia({
      content: '![shot](/api/storage/files/2026/12/00000000-0000-0000-0000-000000000000-x.png)',
    })
    expect(unknown.status).toBe(400)
    expect(unknown.error?.message).toContain('Upload it again')
    expect(unknown.error?.message).not.toContain('/api/upload/image')
  })

  it('leaves another host’s storage URLs to the usual external image handling', async () => {
    const created = await createPostVia({
      content: '![x](https://elsewhere.example.org/api/storage/files/2026/12/abc-x.png)',
    })
    expect(created.status).toBe(201)
  })

  it('promotes on PATCH, and checks a status comment before anything is written', async () => {
    const created = await createPostVia({ content: 'first' })
    const shot = await upload('shot.png', PNG)
    const patched = await patchPost(created.data.id, { content: `![shot](${shot.url})` })
    expect(patched.status).toBe(200)
    expect(urlsIn((await storedPost(created.data.id)).contentJson)[0]).toMatch(
      /^\/api\/storage\/post-images\//
    )

    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const keep = await upload('keep.txt', 'kept\n')
    const refused = await patchPost(created.data.id, {
      statusId: done,
      comment: `Fixed, see [log](${diag.url})`,
      attachments: [{ fileId: keep.fileId }],
    })
    expect(refused.status).toBe(400)
    expect((await fileRow(keep.fileId))!.storageKey).toMatch(/^files\//)
    expect((await storedPost(created.data.id)).statusId).not.toBe(done)
    expect(
      await testDb.select().from(postComments).where(eq(postComments.postId, created.data.id))
    ).toEqual([])
  })

  it('lets an edit keep a file URL the stored post already had', async () => {
    const created = await createPostVia({ content: 'first' })
    const legacy = '/api/storage/files/2026/11/00000000-0000-0000-0000-000000000000-old.txt'
    await testDb
      .update(posts)
      .set({
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'old', marks: [{ type: 'link', attrs: { href: legacy } }] },
              ],
            },
          ],
        } as TiptapContent,
      })
      .where(eq(posts.id, created.data.id))
    const patched = await patchPost(created.data.id, {
      title: 'Renamed',
      content: `[old](${legacy}) and more`,
    })
    expect(patched.status).toBe(200)
  })

  it('promotes a comment image to the comment prefix and refuses a comment link', async () => {
    const post = await createPostVia({ content: 'thread' })
    const shot = await upload('shot.png', PNG)
    const made = await createCommentVia(post.data.id, { content: `![shot](${shot.url})` })
    expect(made.status).toBe(201)
    const [comment] = await testDb
      .select()
      .from(postComments)
      .where(eq(postComments.id, made.data.id as never))
    expect(urlsIn(comment!.contentJson)[0]).toMatch(/^\/api\/storage\/comment-images\//)
    expect(comment!.content).not.toContain('/api/storage/files/')

    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    copies.length = 0
    const refused = await createCommentVia(post.data.id, {
      content: `[log](${diag.url})`,
      attachments: [{ fileId: diag.fileId }],
    })
    expect(refused.status).toBe(400)
    expect(refused.error?.message).toContain('attachments: [{ fileId }]')
    expect(copies).toEqual([])

    const edit = await patchComment(made.data.id, {
      content: `[log](${diag.url})`,
      attachments: [{ fileId: diag.fileId }],
    })
    expect(edit.status).toBe(400)
    expect(copies).toEqual([])
    expect((await fileRow(diag.fileId))!.storageKey).toMatch(/^files\//)
  })

  it("holds a customer's comment whose promoted image the workspace holds images for", async () => {
    moderation.holdImages = true
    const post = await createPostVia({ content: 'thread' })
    const shot = await upload('shot.png', PNG)
    const customer = await seedUser('user')
    await testDb
      .update(files)
      .set({ uploadedById: customer.principalId })
      .where(eq(files.id, shot.fileId))
    const { createComment } = await import('@/lib/server/domains/comments/comment.service')
    const { ANONYMOUS_ACTOR } = await import('@/lib/server/policy')
    const made = await createComment(
      { postId: post.data.id, content: `![shot](${shot.url})` },
      { principalId: customer.principalId, role: 'user' },
      {
        ...ANONYMOUS_ACTOR,
        principalId: customer.principalId,
        role: 'user',
        principalType: 'user',
      },
      { skipDispatch: true }
    )
    const [comment] = await testDb
      .select()
      .from(postComments)
      .where(eq(postComments.id, made.comment.id))
    expect(urlsIn(comment!.contentJson)[0]).toMatch(/^\/api\/storage\/comment-images\//)
    expect(comment!.moderationState).toBe('pending')
  })

  it('promotes changelog and help-center images and refuses file links there', async () => {
    const shot = await upload('shot.png', PNG)
    const entry = await createChangelog(
      {
        title: 'Release',
        content: `![shot](${shot.url})`,
        publishState: { type: 'draft' },
      } as never,
      { principalId: adminPrincipalId, name: 'Admin' }
    )
    expect(urlsIn(entry.contentJson)[0]).toMatch(/^\/api\/storage\/changelog-images\//)

    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    await expect(
      createChangelog(
        {
          title: 'Release',
          content: `[log](${diag.url})`,
          publishState: { type: 'draft' },
        } as never,
        { principalId: adminPrincipalId, name: 'Admin' }
      )
    ).rejects.toThrow(/can't be linked in a changelog entry/)

    const article = await createArticle(
      { title: 'How to', content: `![shot](${shot.url})` } as never,
      adminPrincipalId
    )
    expect(urlsIn(article.contentJson)[0]).toMatch(/^\/api\/storage\/help-center\//)
    await expect(
      createArticle({ title: 'How to', content: `[log](${diag.url})` } as never, adminPrincipalId)
    ).rejects.toThrow(/can't be linked in a help center article/)
  })

  it('takes the URL the upload answered with on a user-content origin', async () => {
    settings.config.userContentUrl = 'https://files.example.net'
    const shot = await upload('shot.png', PNG)
    expect(shot.url).toMatch(/^https:\/\/files\.example\.net\/api\/storage\/files\//)
    const created = await createPostVia({ content: `![shot](${shot.url})` })
    expect(created.status).toBe(201)
    expect(urlsIn((await storedPost(created.data.id)).contentJson)[0]).toMatch(
      /^\/api\/storage\/post-images\//
    )
    const diag = await upload('diagnostics.txt', 'cpu: fine\n')
    const refused = await createPostVia({ content: `[log](${diag.url})` })
    expect(refused.status).toBe(400)
  })

  /**
   * Every other write path, fed what its server function hands it (content
   * sanitised with the uploaded file's src kept): the image comes out
   * promoted, never stored naming the upload, and a file link is refused.
   */
  describe('every write path promotes or refuses', () => {
    /** The writer: a teammate who uploaded the file through their key. */
    type Writer = { principalId: PrincipalId; role: 'admin' }
    type Write = (doc: TiptapContent, writer: Writer) => Promise<unknown>
    const paths: Array<[string, () => Promise<{ write: Write; stored: () => Promise<unknown> }>]> =
      [
        [
          'userEditPost',
          async () => {
            const post = await createPostVia({ content: 'first' })
            const { userEditPost } = await import('@/lib/server/domains/posts/post.user-actions')
            return {
              write: (doc, writer) =>
                userEditPost(
                  post.data.id,
                  { title: 'Edited', content: 'x', contentJson: doc },
                  writer
                ),
              stored: async () => (await storedPost(post.data.id)).contentJson,
            }
          },
        ],
        [
          'userEditComment',
          async () => {
            const post = await createPostVia({ content: 'thread' })
            const made = await createCommentVia(post.data.id, { content: 'first' })
            const { userEditComment } =
              await import('@/lib/server/domains/comments/comment.permissions')
            return {
              write: (doc, writer) =>
                userEditComment(made.data.id as never, 'x', writer, { contentJson: doc }),
              stored: async () =>
                (
                  await testDb
                    .select()
                    .from(postComments)
                    .where(eq(postComments.id, made.data.id as never))
                )[0]!.contentJson,
            }
          },
        ],
        [
          'updateChangelog',
          async () => {
            const { updateChangelog } =
              await import('@/lib/server/domains/changelog/changelog.service')
            const entry = await createChangelog(
              { title: 'Release', content: 'first', publishState: { type: 'draft' } } as never,
              { principalId: adminPrincipalId, name: 'Admin' }
            )
            let last: unknown
            return {
              write: async (doc, writer) => {
                last = (await updateChangelog(entry.id, { contentJson: doc }, writer)).contentJson
              },
              stored: async () => last,
            }
          },
        ],
        [
          'upsertChangelogTranslation',
          async () => {
            const { upsertChangelogTranslation } =
              await import('@/lib/server/domains/changelog/changelog-translations.service')
            const entry = await createChangelog(
              { title: 'Release', content: 'first', publishState: { type: 'draft' } } as never,
              { principalId: adminPrincipalId, name: 'Admin' }
            )
            let last: unknown
            return {
              write: async (doc, writer) => {
                last = (
                  await upsertChangelogTranslation(
                    entry.id,
                    { locale: 'fr', title: 'Version', content: 'x', contentJson: doc } as never,
                    writer.principalId
                  )
                ).contentJson
              },
              stored: async () => last,
            }
          },
        ],
        [
          'updateArticle',
          async () => {
            const { updateArticle } =
              await import('@/lib/server/domains/help-center/help-center.article.service')
            const article = await createArticle(
              { title: 'How to', content: 'first' } as never,
              adminPrincipalId
            )
            let last: unknown
            return {
              write: async (doc, writer) => {
                last = (
                  await updateArticle(
                    article.id,
                    { contentJson: doc },
                    undefined,
                    writer.principalId
                  )
                ).contentJson
              },
              stored: async () => last,
            }
          },
        ],
        [
          'upsertArticleTranslation',
          async () => {
            const { upsertArticleTranslation } =
              await import('@/lib/server/domains/help-center/help-center-translations.service')
            const article = await createArticle(
              { title: 'How to', content: 'first' } as never,
              adminPrincipalId
            )
            let last: { contentJson: unknown; content: string } | null = null
            return {
              write: async (doc, writer) => {
                last = await upsertArticleTranslation(
                  {
                    articleId: article.id,
                    locale: 'fr',
                    title: 'Version',
                    content: 'x',
                    contentJson: doc,
                  },
                  { writerPrincipalId: writer.principalId }
                )
                expect(last.content).not.toContain('/api/storage/files/')
              },
              stored: async () => last?.contentJson,
            }
          },
        ],
      ]

    for (const [name, setup] of paths) {
      it(name, async () => {
        const { write, stored } = await setup()
        const { sanitizeTiptapContent } = await import('@/lib/server/sanitize-tiptap')
        const shot = await upload('shot.png', PNG)
        const writer = { principalId: await uploaderOf(shot.fileId), role: 'admin' as const }
        await write(sanitizeTiptapContent(imageDoc(shot.url), { keepPipelineMedia: true }), writer)
        const [src] = urlsIn(await stored())
        expect(src).toMatch(
          /^\/api\/storage\/(post|comment|changelog)-images\/|^\/api\/storage\/help-center\//
        )

        const diag = await upload('diagnostics.txt', 'cpu: fine\n')
        const link: TiptapContent = {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'log', marks: [{ type: 'link', attrs: { href: diag.url } }] },
              ],
            },
          ],
        } as TiptapContent
        await expect(
          write(sanitizeTiptapContent(link, { keepPipelineMedia: true }), writer)
        ).rejects.toThrow(/can't be linked/)
      })
    }
  })

  describe('who may use a file inline', () => {
    it('a sender who may not attach any file uses only their own uploads', async () => {
      const shot = await upload('shot.png', PNG)
      const other = await seedUser('user')
      await expect(
        promoteInlineFiles(imageDoc(shot.url), {
          contentType: 'post',
          sender: { principalId: other.principalId, canAttachAnyFile: false },
        })
      ).rejects.toThrow(/can't be shown inline/)
      expect(copies).toEqual([])

      const own = await promoteInlineFiles(imageDoc(shot.url), {
        contentType: 'post',
        sender: { principalId: await uploaderOf(shot.fileId), canAttachAnyFile: false },
      })
      expect(urlsIn(own.content)[0]).toMatch(/^\/api\/storage\/post-images\//)
    })

    it('a teammate may use any staged file, but a file owned elsewhere only by its uploader', async () => {
      const shot = await upload('shot.png', PNG)
      const mate = await seedUser('member')
      const staged = await promoteInlineFiles(imageDoc(shot.url), {
        contentType: 'post',
        sender: { principalId: mate.principalId, canAttachAnyFile: true },
      })
      expect(urlsIn(staged.content)[0]).toMatch(/^\/api\/storage\/post-images\//)

      await testDb
        .update(files)
        .set({ attachedAt: new Date(), messageId: null })
        .where(eq(files.id, shot.fileId))
      await expect(
        promoteInlineFiles(imageDoc(shot.url), {
          contentType: 'post',
          sender: { principalId: mate.principalId, canAttachAnyFile: true },
        })
      ).rejects.toThrow(/can't be shown inline/)
      const byUploader = await promoteInlineFiles(imageDoc(shot.url), {
        contentType: 'post',
        sender: { principalId: await uploaderOf(shot.fileId), canAttachAnyFile: false },
      })
      expect(urlsIn(byUploader.content)[0]).toMatch(/^\/api\/storage\/post-images\//)
    })

    it('a video node takes a playable video into a public prefix; an image node does not', async () => {
      const mp4 = Uint8Array.from([
        0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34,
        0x32, 0x69, 0x73, 0x6f, 0x6d,
      ])
      const clip = await upload('clip.mp4', mp4)
      expect((await fileRow(clip.fileId))!.family).toBe('video')
      for (const contentType of ['post', 'comment', 'changelog', 'help-center'] as const) {
        const out = await promoteInlineFiles(imageDoc(clip.url, 'video'), {
          contentType,
          sender: { principalId: adminPrincipalId, canAttachAnyFile: true },
        })
        const key = urlsIn(out.content)[0]!.slice('/api/storage/'.length)
        const { isPublicStorageKey } = await import('@/lib/server/storage/s3')
        expect(isPublicStorageKey(key)).toBe(true)
      }
      await expect(
        promoteInlineFiles(imageDoc(clip.url), {
          contentType: 'post',
          sender: { principalId: adminPrincipalId, canAttachAnyFile: true },
        })
      ).rejects.toThrow(/can't be shown inline/)
    })

    it('leaves content that names no uploaded file as it was', async () => {
      const doc = imageDoc('https://cdn.example.org/a.png')
      const out = await promoteInlineFiles(doc, {
        contentType: 'post',
        sender: { principalId: adminPrincipalId, canAttachAnyFile: true },
      })
      expect(out.content).toBe(doc)
    })
  })
  describe('copies made for a write that fails, or made before', () => {
    /** Public copies in a content prefix. */
    const keysUnder = (prefix: string) =>
      [...bucket.keys()].filter((k) => k.startsWith(`${prefix}/`))
    const missingFile = () => createId('file') as FileId

    it('a post refused after its image was copied deletes the copy and notes nothing', async () => {
      const shot = await upload('shot.png', PNG)
      const created = await createPostVia({
        content: `![shot](${shot.url})`,
        attachments: [{ fileId: missingFile() }],
      })
      expect(created.status).toBe(400)
      expect(copies).toHaveLength(1)
      expect(keysUnder('post-images')).toEqual([])
      expect((await fileRow(shot.fileId))!.meta.promoted).toBeUndefined()

      const post = await createPostVia({ content: 'first' })
      const patched = await patchPost(post.data.id, {
        content: `![shot](${shot.url})`,
        attachments: [{ fileId: missingFile() }],
      })
      expect(patched.status).toBe(400)
      expect(keysUnder('post-images')).toEqual([])
    })

    it('a comment refused after its image was copied deletes the copy, on create and on edit', async () => {
      const post = await createPostVia({ content: 'thread' })
      const shot = await upload('shot.png', PNG)
      const refused = await createCommentVia(post.data.id, {
        content: `![shot](${shot.url})`,
        attachments: [{ fileId: missingFile() }],
      })
      expect(refused.status).toBe(400)
      expect(copies).toHaveLength(1)
      expect(keysUnder('comment-images')).toEqual([])

      const made = await createCommentVia(post.data.id, { content: 'first' })
      const edit = await patchComment(made.data.id, {
        content: `![shot](${shot.url})`,
        attachments: [{ fileId: missingFile() }],
      })
      expect(edit.status).toBe(400)
      expect(keysUnder('comment-images')).toEqual([])
    })

    it('a changelog entry or article refused after its image was copied deletes the copy', async () => {
      const shot = await upload('shot.png', PNG)
      await expect(
        createArticle(
          {
            title: 'How to',
            content: `![shot](${shot.url})`,
            categoryId: createId('kb_category'),
          } as never,
          adminPrincipalId
        )
      ).rejects.toThrow(/Category not found/)
      expect(copies).toHaveLength(1)
      expect(keysUnder('help-center')).toEqual([])

      const { updateArticle } =
        await import('@/lib/server/domains/help-center/help-center.article.service')
      const article = await createArticle(
        { title: 'How to', content: 'first' } as never,
        adminPrincipalId
      )
      await expect(
        updateArticle(article.id, {
          content: `![shot](${shot.url})`,
          categoryId: createId('kb_category'),
        } as never)
      ).rejects.toThrow(/Category not found/)
      expect(keysUnder('help-center')).toEqual([])

      languageRead.fails = true
      await expect(
        createChangelog(
          {
            title: 'Release',
            content: `![shot](${shot.url})`,
            publishState: { type: 'draft' },
          } as never,
          { principalId: adminPrincipalId, name: 'Admin' }
        )
      ).rejects.toThrow('settings unavailable')
      expect(copies).toHaveLength(3)
      expect(keysUnder('changelog-images')).toEqual([])
    })

    it('settles once: a discard after commit keeps the copy, and run picks the outcome', async () => {
      const shot = await upload('shot.png', PNG)
      const sender = { principalId: adminPrincipalId, canAttachAnyFile: true }
      const kept = await promoteInlineFiles(imageDoc(shot.url), { contentType: 'post', sender })
      await kept.committed()
      await kept.discard()
      expect(keysUnder('post-images')).toHaveLength(1)

      const again = await upload('again.png', PNG)
      const failed = await promoteInlineFiles(imageDoc(again.url), { contentType: 'post', sender })
      expect(keysUnder('post-images')).toHaveLength(2)
      await expect(
        failed.run(async () => {
          throw new Error('write failed')
        })
      ).rejects.toThrow('write failed')
      expect(keysUnder('post-images')).toHaveLength(1)
    })

    it('shows an upload a second time from the copy made the first time', async () => {
      const shot = await upload('shot.png', PNG)
      const first = await createPostVia({ content: `![shot](${shot.url})` })
      const second = await createPostVia({ content: `![again](${shot.url})` })
      expect(first.status).toBe(201)
      expect(second.status).toBe(201)
      const [a] = urlsIn((await storedPost(first.data.id)).contentJson)
      const [b] = urlsIn((await storedPost(second.data.id)).contentJson)
      expect(b).toBe(a)
      expect(copies).toHaveLength(1)
      expect((await fileRow(shot.fileId))!.meta.promoted).toEqual({
        'post-images': a!.slice('/api/storage/'.length),
      })
      // Another prefix is another copy, noted beside the first.
      const comment = await createCommentVia(first.data.id, { content: `![shot](${shot.url})` })
      expect(comment.status).toBe(201)
      expect(copies).toHaveLength(2)
      expect(Object.keys((await fileRow(shot.fileId))!.meta.promoted!).sort()).toEqual([
        'comment-images',
        'post-images',
      ])

      // A copy no longer stored is made again.
      bucket.delete(a!.slice('/api/storage/'.length))
      const third = await createPostVia({ content: `![shot](${shot.url})` })
      expect(third.status).toBe(201)
      expect(copies).toHaveLength(3)
      expect(urlsIn((await storedPost(third.data.id)).contentJson)[0]).not.toBe(a)
    })
  })

  describe('held media and chat images', () => {
    const mp4 = Uint8Array.from([
      0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34,
      0x32, 0x69, 0x73, 0x6f, 0x6d,
    ])

    it("holds a customer's post whose promoted video the workspace holds images for", async () => {
      moderation.holdImages = true
      const clip = await upload('clip.mp4', mp4)
      const customer = await seedUser('user')
      await testDb
        .update(files)
        .set({ uploadedById: customer.principalId })
        .where(eq(files.id, clip.fileId))
      const { createPost } = await import('@/lib/server/domains/posts/post.service')
      const { ANONYMOUS_ACTOR } = await import('@/lib/server/policy')
      const made = await createPost(
        { boardId: board, title: 'Clip', content: '', contentJson: imageDoc(clip.url, 'video') },
        {
          principalId: customer.principalId,
          actor: {
            ...ANONYMOUS_ACTOR,
            principalId: customer.principalId,
            role: 'user',
            principalType: 'user',
          },
        },
        { skipDispatch: true }
      )
      const row = await storedPost(made.id)
      expect(urlsIn(row.contentJson)[0]).toMatch(/^\/api\/storage\/post-media\//)
      expect(row.moderationState).toBe('pending')
    })

    it('a promoted chat image becomes an ordinary image', async () => {
      const shot = await upload('shot.png', PNG)
      const out = await promoteInlineFiles(imageDoc(shot.url, 'chatImage'), {
        contentType: 'comment',
        sender: { principalId: adminPrincipalId, canAttachAnyFile: true },
      })
      const [node] = (out.content as unknown as { content: Array<{ type: string }> }).content
      expect(node!.type).toBe('image')
    })
  })

  describe('team writes that name a file', () => {
    it('create and update of a changelog entry or article answer alike for the same writer', async () => {
      const shot = await upload('shot.png', PNG)
      const writer = await uploaderOf(shot.fileId)
      const owner = await createPostVia({ content: 'one', attachments: [{ fileId: shot.fileId }] })
      expect(owner.status).toBe(201)
      const owned = (await fileRow(shot.fileId))!.storageKey
      const doc = imageDoc(`/api/storage/${owned}`)
      const attachedElsewhere = new RegExp(
        `Image ${shot.fileId} can't be shown inline: it is attached elsewhere`
      )

      await expect(
        createChangelog(
          {
            title: 'Release',
            content: 'x',
            contentJson: doc,
            publishState: { type: 'draft' },
          } as never,
          { principalId: writer, name: 'Admin' }
        )
      ).rejects.toThrow(attachedElsewhere)
      const { updateChangelog } = await import('@/lib/server/domains/changelog/changelog.service')
      const entry = await createChangelog(
        { title: 'Release', content: 'first', publishState: { type: 'draft' } } as never,
        { principalId: adminPrincipalId, name: 'Admin' }
      )
      await expect(
        updateChangelog(entry.id, { contentJson: doc }, { principalId: writer })
      ).rejects.toThrow(attachedElsewhere)

      await expect(
        createArticle(
          { title: 'How to', content: 'x', contentJson: doc } as never,
          writer,
          adminPrincipalId
        )
      ).rejects.toThrow(attachedElsewhere)
      const { updateArticle } =
        await import('@/lib/server/domains/help-center/help-center.article.service')
      const article = await createArticle(
        { title: 'How to', content: 'first' } as never,
        adminPrincipalId
      )
      await expect(
        updateArticle(article.id, { contentJson: doc }, undefined, writer)
      ).rejects.toThrow(attachedElsewhere)
    })

    it('a refusal there names no upload route the writer may not have', async () => {
      const diag = await upload('diagnostics.txt', 'cpu: fine\n')
      const refusal = createChangelog(
        {
          title: 'Release',
          content: `![log](${diag.url})`,
          publishState: { type: 'draft' },
        } as never,
        { principalId: adminPrincipalId, name: 'Admin' }
      ).catch((err: Error) => err.message)
      const message = await refusal
      expect(message).toMatch(/Only images up to 5 MB and playable videos/)
      expect(message).not.toContain('/api/upload/image')
    })
  })

  describe('text carried over from elsewhere', () => {
    it('drops file URLs it cannot keep instead of refusing, and keeps the rest', async () => {
      const diag = await upload('diagnostics.txt', 'cpu: fine\n')
      const shot = await upload('shot.png', PNG)
      const absolute = new URL(diag.url, ORIGIN).toString()
      const { createPost } = await import('@/lib/server/domains/posts/post.service')
      const { createComment } = await import('@/lib/server/domains/comments/comment.service')
      const { ANONYMOUS_ACTOR } = await import('@/lib/server/policy')
      const author = await uploaderOf(shot.fileId)
      const actor: Actor = {
        ...ANONYMOUS_ACTOR,
        principalId: author,
        permissions: new Set([PERMISSIONS.COMMENT_VIEW_PRIVATE]),
        role: 'admin',
        principalType: 'user',
      }
      const body = [
        `Logs at ${absolute}`,
        `See [the log](${diag.url}).`,
        `![log](${diag.url})`,
        `![shot](${shot.url})`,
      ].join('\n\n')
      const made = await createPost(
        { boardId: board, title: 'From chat', content: body },
        { principalId: author, actor },
        { skipDispatch: true, unusableFiles: 'strip' }
      )
      const row = await storedPost(made.id)
      expect(row.content).toContain('Logs at')
      expect(row.content).toContain('the log')
      expect(row.content).not.toContain('/api/storage/files/')
      expect(urlsIn(row.contentJson)).toEqual([
        expect.stringMatching(/^\/api\/storage\/post-images\//),
      ])

      const comment = await createComment(
        { postId: made.id, content: body, isPrivate: true },
        { principalId: author, role: 'admin' },
        actor,
        { skipDispatch: true, unusableFiles: 'strip' }
      )
      expect(comment.comment.content).toContain('Logs at')
      expect(comment.comment.content).not.toContain('/api/storage/files/')
    })
  })
})
