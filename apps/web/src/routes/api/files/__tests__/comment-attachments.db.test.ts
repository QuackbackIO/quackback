/**
 * Files on comments, end to end through the public API: attach on create and
 * update, read back on every comment read, the retention sweep, the stable
 * link, and what the comment events carry.
 *
 * Real Postgres (rolled back per test), real API keys, the real route
 * handlers and the real link signer. The object store is an in-memory map.
 * Events stop at the outbox, after the catalogue schema has shaped them.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type FileId,
  type PostCommentId,
  type PostId,
  type PostStatusId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, eq, files, postComments, postStatuses, principal, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { Actor } from '@/lib/server/policy'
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
vi.mock('@/lib/server/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    config: {
      s3Bucket: 'env-bucket',
      s3Region: 'env-region',
      s3AccessKeyId: 'env-access-key',
      s3SecretAccessKey: 'fixture-secret',
      s3ForcePathStyle: true,
      s3Proxy: false,
      s3PublicUrl: undefined,
      baseUrl: 'https://example.com',
    },
    getBaseUrl: () => 'https://example.com',
  }
})
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_PORTAL_CONFIG } = await import('@/lib/server/domains/settings/settings.types')
  return {
    ...actual,
    getPortalConfig: async () => ({
      ...DEFAULT_PORTAL_CONFIG,
      moderationDefault: { ...DEFAULT_PORTAL_CONFIG.moderationDefault, ...portal.moderation },
    }),
  }
})
/** What the workspace holds for review; each test starts with nothing held. */
const portal = vi.hoisted(() => ({ moderation: {} as Record<string, unknown> }))
/** Every event dispatched, as its catalogue schema leaves it for the outbox. */
const events = vi.hoisted(() => ({ sent: [] as Array<{ type: string; data: unknown }> }))
vi.mock('@/lib/server/events/process', () => ({
  processEvent: async (event: { type: string; data: unknown }) => {
    const { getEventDefinition } = await import('@/lib/server/events/catalogue')
    events.sent.push({
      type: event.type,
      data: getEventDefinition(event.type as never)!.payload.parse(event.data),
    })
  },
}))
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async () => ({ inserted: true, jobId: 'job_x' })),
}))
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => undefined }))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generatePostEmbedding: async () => undefined,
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
      async (key: string, _seconds: number, downloadName?: string, inlineType?: string) =>
        `https://bucket.example.com/${key}?${new URLSearchParams({
          ...(downloadName ? { download: downloadName } : {}),
          ...(inlineType ? { type: inlineType } : {}),
        })}`
    ),
  }
})

/** Who the stable link's session resolves to; null is a signed-out reader. */
const reader = vi.hoisted(() => ({
  actor: null as unknown,
  portal: { granted: true } as { granted: boolean },
}))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()),
  hasAuthCredentials: () => reader.actor !== null,
  getOptionalAuth: async () => (reader.actor ? { marker: 'session' } : null),
  policyActorFromAuth: async (auth: unknown) =>
    auth ? reader.actor : (await import('@/lib/server/policy')).ANONYMOUS_ACTOR,
}))
vi.mock('@/lib/server/functions/widget-auth', () => ({
  getOptionalWidgetAuth: async () => null,
}))
vi.mock('@/lib/server/functions/portal-access', () => ({
  resolvePortalAccessForRequest: async () => reader.portal,
}))

const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
const { sweepFileRetention } = await import('@/lib/server/domains/files/files.retention')
const { getPublicPostDetail } = await import('@/lib/server/domains/posts/post.public.detail')
const { Route: FilesRoute } = await import('../../v1/files/index')
const { Route: PostsRoute } = await import('../../v1/posts/index')
const { Route: PostCommentsRoute } = await import('../../v1/posts/$postId.comments')
const { Route: CommentRoute } = await import('../../v1/comments/$commentId')
const { Route: CommentFileRoute } = await import('../comment.$commentId.$fileId')

type Handler = (args: { request: Request; params: Record<string, string> }) => Promise<Response>
const handlers = (route: unknown) =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id, commentId: files.commentId }).from(files).limit(0)
  },
})

const DAY = 86_400_000
const ORIGIN = 'https://example.com'

let adminToken = ''
let adminPrincipalId: PrincipalId
let board: BoardId
let postId: PostId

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

/** A real one-pixel PNG: the upload reads what a file is from its bytes. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
)
const uploadImage = (name: string) => uploadFile(name, PNG)

/** The head of an MP4 file: enough for the stored type to be sniffed as video. */
const MP4 = Uint8Array.from([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32,
  0x69, 0x73, 0x6f, 0x6d,
])

async function uploadFile(name: string, body: string | Uint8Array, token = adminToken) {
  const res = await handlers(FilesRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: (typeof body === 'string' ? new TextEncoder().encode(body) : body) as BodyInit,
    }),
    params: {},
  })
  return ((await res.json()) as { data: { fileId: string } }).data.fileId
}

interface ApiAttachment {
  fileId: string
  name: string
  contentType: string
  size: number
  family: string
  url: string
}
interface ApiComment {
  id: string
  content: string
  attachments: ApiAttachment[]
  replies?: ApiComment[]
}
type Answer = { status: number; data: ApiComment; error?: { code: string; message: string } }

async function answer(res: Response): Promise<Answer> {
  const body = (await res.json()) as { data: ApiComment; error?: Answer['error'] }
  return { status: res.status, data: body.data, error: body.error }
}

const answerOf = (res: Response) => answer(res)

async function createCommentVia(body: Record<string, unknown>, token = adminToken) {
  return answer(
    await handlers(PostCommentsRoute).POST!({
      request: new Request(`${ORIGIN}/api/v1/posts/${postId}/comments`, {
        method: 'POST',
        headers: json(token),
        body: JSON.stringify(body),
      }),
      params: { postId },
    })
  )
}

async function patchComment(commentId: string, body: Record<string, unknown>, token = adminToken) {
  return answer(
    await handlers(CommentRoute).PATCH!({
      request: new Request(`${ORIGIN}/api/v1/comments/${commentId}`, {
        method: 'PATCH',
        headers: json(token),
        body: JSON.stringify(body),
      }),
      params: { commentId },
    })
  )
}

async function getComment(commentId: string) {
  return answer(
    await handlers(CommentRoute).GET!({
      request: new Request(`${ORIGIN}/api/v1/comments/${commentId}`, { headers: json(adminToken) }),
      params: { commentId },
    })
  )
}

async function listComments(): Promise<ApiComment[]> {
  const res = await handlers(PostCommentsRoute).GET!({
    request: new Request(`${ORIGIN}/api/v1/posts/${postId}/comments`, {
      headers: json(adminToken),
    }),
    params: { postId },
  })
  return ((await res.json()) as { data: ApiComment[] }).data
}

function openStable(url: string, token: string | null = null) {
  const [, , , , commentId, fileId] = new URL(url, ORIGIN).pathname.split('/')
  return handlers(CommentFileRoute).GET!({
    request: new Request(new URL(url, ORIGIN), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }),
    params: { commentId: commentId!, fileId: fileId! },
  })
}

async function fileRow(id: string) {
  const [row] = await testDb
    .select()
    .from(files)
    .where(eq(files.id, id as FileId))
  return row
}

const ANONYMOUS: Actor = {
  principalId: null,
  role: null,
  principalType: 'anonymous',
  segmentIds: new Set(),
  permissions: new Set(),
}

const eventsOf = (type: string) => events.sent.filter((e) => e.type === type).map((e) => e.data)

beforeEach(async () => {
  await fixture.begin()
  bucket.clear()
  copies.length = 0
  portal.moderation = {}
  events.sent.length = 0
  reader.actor = null
  reader.portal = { granted: true }
  board = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id: board, name: 'Feedback', slug: String(board), access: DEFAULT_BOARD_ACCESS })
  const open = createId('post_status') as PostStatusId
  await testDb
    .insert(postStatuses)
    .values({ id: open, name: 'Open', slug: `open-${open}`, isDefault: true })
  const admin = await seedUser('admin')
  adminPrincipalId = admin.principalId
  adminToken = (
    await createApiKey(
      { name: 'Admin', scopes: ['read:feedback', 'write:feedback'] } as never,
      admin.principalId
    )
  ).plainTextKey
  const created = await handlers(PostsRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/posts`, {
      method: 'POST',
      headers: json(adminToken),
      body: JSON.stringify({ boardId: board, title: 'Thread' }),
    }),
    params: {},
  })
  postId = ((await created.json()) as { data: { id: PostId } }).data.id
  events.sent.length = 0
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

const TEAM_ONLY = { ...DEFAULT_BOARD_ACCESS, view: 'team' as const }
const asUser = (principalId: PrincipalId): Actor => ({
  principalId,
  role: 'user',
  principalType: 'user',
  segmentIds: new Set(),
  permissions: new Set(),
})
const stateOf = async (commentId: string) =>
  (
    await testDb
      .select({ state: postComments.moderationState })
      .from(postComments)
      .where(eq(postComments.id, commentId as PostCommentId))
  )[0]?.state

describe.skipIf(!fixture.available)('files on comments through the API', () => {
  it('holds a customer comment that attaches an image when images are held, as an inline image is', async () => {
    const customer = await seedUser('user')
    const image = await uploadImage('shot.png')
    const text = await uploadFile('log.txt', 'text')
    const by = { authorPrincipalId: customer.principalId }

    // Nothing held: an image publishes.
    const free = await createCommentVia({
      content: 'One.',
      ...by,
      attachments: [{ fileId: image }],
    })
    expect(free.status).toBe(201)
    expect(await stateOf(free.data.id)).toBe('published')

    portal.moderation = { holdImages: true }
    const image2 = await uploadImage('shot2.png')
    const held = await createCommentVia({
      content: 'Two.',
      ...by,
      attachments: [{ fileId: text }, { fileId: image2 }],
    })
    expect(held.status).toBe(201)
    expect(await stateOf(held.data.id)).toBe('pending')
    expect(eventsOf('comment.created')).toHaveLength(1)

    // A file that is no image is not held, and a teammate's image is not either.
    const text2 = await uploadFile('log2.txt', 'text')
    const plain = await createCommentVia({
      content: 'Three.',
      ...by,
      attachments: [{ fileId: text2 }],
    })
    expect(await stateOf(plain.data.id)).toBe('published')
    const image3 = await uploadImage('shot3.png')
    const team = await createCommentVia({ content: 'Four.', attachments: [{ fileId: image3 }] })
    expect(await stateOf(team.data.id)).toBe('published')

    // A video is held as an image is.
    const clip = await uploadFile('clip.mp4', MP4)
    const video = await createCommentVia({
      content: 'Five.',
      ...by,
      attachments: [{ fileId: clip }],
    })
    expect(video.status).toBe(201)
    expect(await stateOf(video.data.id)).toBe('pending')
  })

  it('holds a published customer comment again when its author edits a video onto it', async () => {
    const customer = await seedUser('user')
    const created = await createCommentVia({
      content: 'Plain.',
      authorPrincipalId: customer.principalId,
    })
    const commentId = created.data.id as PostCommentId
    portal.moderation = { holdImages: true }
    const { userEditComment } = await import('@/lib/server/domains/comments/comment.permissions')
    const clip = await uploadFile('clip.mp4', MP4)
    const editor = { principalId: customer.principalId, role: 'user' as const }
    await userEditComment(commentId, 'Plain.', editor, {
      attachments: [{ fileId: clip }],
      attachmentSender: { principalId: adminPrincipalId, canAttachAnyFile: true },
    })
    expect(await stateOf(commentId)).toBe('pending')

    // The video it already carries holds it on a later edit too.
    await testDb
      .update(postComments)
      .set({ moderationState: 'published' })
      .where(eq(postComments.id, commentId))
    await userEditComment(commentId, 'Still plain.', editor)
    expect(await stateOf(commentId)).toBe('pending')
  })

  it('holds a published customer comment again when its author edits an image onto it', async () => {
    const customer = await seedUser('user')
    const created = await createCommentVia({
      content: 'Plain.',
      authorPrincipalId: customer.principalId,
    })
    const commentId = created.data.id as PostCommentId
    expect(await stateOf(commentId)).toBe('published')
    portal.moderation = { holdImages: true }
    events.sent.length = 0

    const { userEditComment } = await import('@/lib/server/domains/comments/comment.permissions')
    const image = await uploadImage('shot.png')
    const sender = { principalId: adminPrincipalId, canAttachAnyFile: true }
    const editor = { principalId: customer.principalId, role: 'user' as const }
    await userEditComment(commentId, 'Plain.', editor, {
      attachments: [{ fileId: image }],
      attachmentSender: sender,
    })
    expect(await stateOf(commentId)).toBe('pending')
    // Held: the event says the files changed, and names none of them.
    await vi.waitFor(() => expect(eventsOf('comment.updated')).toHaveLength(1))
    const [event] = eventsOf('comment.updated') as Array<{
      comment: Record<string, unknown>
      changedFields: string[]
    }>
    expect(event!.changedFields).toEqual(['attachments'])
    expect(event!.comment).not.toHaveProperty('attachments')
    expect(JSON.stringify(event)).not.toContain(image)

    // The image it already carries holds it on a later edit too, as an inline one would.
    await testDb
      .update(postComments)
      .set({ moderationState: 'published' })
      .where(eq(postComments.id, commentId))
    await userEditComment(commentId, 'Still plain.', editor)
    expect(await stateOf(commentId)).toBe('pending')
  })

  it('holds a customer post that attaches an image when images are held', async () => {
    const customer = await seedUser('user')
    portal.moderation = { holdImages: true }
    const { createPost } = await import('@/lib/server/domains/posts/post.service')
    const { posts } = await import('@/lib/server/db')
    const make = async (name: string) => {
      const fileId = name.endsWith('.png')
        ? await uploadImage(name)
        : await uploadFile(name, name.endsWith('.mp4') ? MP4 : 'x')
      const post = await createPost(
        { boardId: board, title: `With ${name}`, content: '', attachments: [{ fileId }] } as never,
        {
          principalId: customer.principalId,
          userId: customer.userId,
          name: 'Cass',
          email: 'cass@acme.test',
          actor: asUser(customer.principalId),
        } as never,
        { attachmentSender: { principalId: adminPrincipalId, canAttachAnyFile: true } }
      )
      const [row] = await testDb
        .select({ state: posts.moderationState })
        .from(posts)
        .where(eq(posts.id, post.id))
      return row!.state
    }
    expect(await make('shot.png')).toBe('pending')
    expect(await make('clip.mp4')).toBe('pending')
    expect(await make('log.txt')).toBe('published')
  })

  it('checks the status a comment names before it copies any file', async () => {
    const fileId = await uploadFile('a.txt', 'a')
    const { createComment } = await import('@/lib/server/domains/comments/comment.service')
    const teamActor: Actor = {
      principalId: adminPrincipalId,
      role: 'admin',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(['post.set_status', 'comment.create'] as never),
    }
    copies.length = 0
    await expect(
      createComment(
        {
          postId,
          content: 'Done.',
          statusId: createId('post_status') as PostStatusId,
          attachments: [{ fileId }],
        } as never,
        {
          principalId: adminPrincipalId,
          role: 'admin',
          name: 'Mate',
          email: 'm@acme.test',
        } as never,
        teamActor,
        { attachmentSender: { principalId: adminPrincipalId, canAttachAnyFile: true } }
      )
    ).rejects.toMatchObject({ code: 'STATUS_NOT_FOUND' })
    expect(copies).toEqual([])
  })

  it('serves a comment file by stable link only to a reader who may see the comment', async () => {
    const customer = await seedUser('user')
    const stranger = await seedUser('user')

    // A team-only board: nobody but the team.
    const teamBoard = createId('board') as BoardId
    await testDb
      .insert(boards)
      .values({ id: teamBoard, name: 'Internal', slug: String(teamBoard), access: TEAM_ONLY })
    const teamPost = await handlers(PostsRoute).POST!({
      request: new Request(`${ORIGIN}/api/v1/posts`, {
        method: 'POST',
        headers: json(adminToken),
        body: JSON.stringify({ boardId: teamBoard, title: 'Internal' }),
      }),
      params: {},
    })
    const teamPostId = ((await teamPost.json()) as { data: { id: PostId } }).data.id
    const onTeamBoard = answerOf(
      await handlers(PostCommentsRoute).POST!({
        request: new Request(`${ORIGIN}/api/v1/posts/${teamPostId}/comments`, {
          method: 'POST',
          headers: json(adminToken),
          body: JSON.stringify({
            content: 'Internal.',
            attachments: [{ fileId: await uploadFile('i.txt', 'i') }],
          }),
        }),
        params: { postId: teamPostId },
      })
    )
    const teamUrl = (await onTeamBoard).data.attachments[0]!.url
    expect((await openStable(teamUrl)).status).toBe(404)
    reader.actor = asUser(stranger.principalId)
    expect((await openStable(teamUrl)).status).toBe(404)
    reader.actor = null
    expect((await openStable(teamUrl, adminToken)).status).toBe(302)

    // A private comment on a public board: the team only.
    const note = await createCommentVia({
      content: 'Note.',
      isPrivate: true,
      attachments: [{ fileId: await uploadFile('n.txt', 'n') }],
    })
    const noteUrl = note.data.attachments[0]!.url
    expect((await openStable(noteUrl)).status).toBe(404)
    reader.actor = asUser(stranger.principalId)
    expect((await openStable(noteUrl)).status).toBe(404)
    reader.actor = null
    expect((await openStable(noteUrl, adminToken)).status).toBe(302)

    // A comment held for review: its author and the team.
    const mine = await createCommentVia({
      content: 'Mine.',
      authorPrincipalId: customer.principalId,
      attachments: [{ fileId: await uploadFile('m.txt', 'm') }],
    })
    await testDb
      .update(postComments)
      .set({ moderationState: 'pending' })
      .where(eq(postComments.id, mine.data.id as PostCommentId))
    const mineUrl = mine.data.attachments[0]!.url
    reader.actor = asUser(customer.principalId)
    expect((await openStable(mineUrl)).status).toBe(302)
    reader.actor = asUser(stranger.principalId)
    expect((await openStable(mineUrl)).status).toBe(404)
  })

  it('sends post.updated and comment.updated in one shape: the files and what changed', async () => {
    const a = await uploadFile('a.txt', 'a')
    const created = await createCommentVia({ content: 'One.', attachments: [{ fileId: a }] })
    const commentId = created.data.id
    const file = { fileId: a, url: `/api/files/comment/${commentId}/${a}` }
    events.sent.length = 0

    await patchComment(commentId, { content: 'Two.' })
    await patchComment(commentId, { content: 'Two.', attachments: [{ fileId: a }] })
    await patchComment(commentId, { content: 'Three.', attachments: [] })
    await vi.waitFor(() =>
      expect(eventsOf('comment.updated')).toMatchObject([
        { comment: { attachments: [file] }, changedFields: ['content'] },
        { comment: { attachments: [file] }, changedFields: ['attachments'] },
        { comment: { attachments: [] }, changedFields: ['content', 'attachments'] },
      ])
    )

    const b = await uploadFile('b.txt', 'b')
    const { Route: PostRoute } = await import('../../v1/posts/$postId')
    const patchPost = (body: Record<string, unknown>) =>
      handlers(PostRoute).PATCH!({
        request: new Request(`${ORIGIN}/api/v1/posts/${postId}`, {
          method: 'PATCH',
          headers: json(adminToken),
          body: JSON.stringify(body),
        }),
        params: { postId },
      })
    expect((await patchPost({ attachments: [{ fileId: b }] })).status).toBe(200)
    expect((await patchPost({ title: 'Renamed' })).status).toBe(200)
    const postFile = { fileId: b, url: `/api/files/post/${postId}/${b}` }
    await vi.waitFor(() =>
      expect(eventsOf('post.updated')).toMatchObject([
        { post: { attachments: [postFile] }, changedFields: ['attachments'] },
        { post: { title: 'Renamed', attachments: [postFile] }, changedFields: ['title'] },
      ])
    )
  })

  it('attaches on create and returns the files on every read of the comment', async () => {
    const fileId = await uploadFile('trace.txt', 'line one\n')
    const created = await createCommentVia({
      content: 'Trace attached.',
      attachments: [{ fileId }],
    })
    expect(created.status).toBe(201)
    const commentId = created.data.id
    const stable = `/api/files/comment/${commentId}/${fileId}`
    const expected = [
      {
        fileId,
        name: 'trace.txt',
        contentType: 'text/plain',
        size: 9,
        family: 'text',
        url: stable,
      },
    ]
    expect(created.data.attachments).toEqual(expected)
    expect((await getComment(commentId)).data.attachments).toEqual(expected)
    expect((await listComments())[0]!.attachments).toEqual(expected)

    // The same id, moved out of staging and owned by the comment.
    const row = (await fileRow(fileId))!
    expect(row.commentId).toBe(commentId)
    expect(row.storageKey.startsWith('attachments/')).toBe(true)

    // Kept by the sweep, and read through the stable link a month on.
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start + 32 * DAY)
    await sweepFileRetention({ now: new Date() })
    expect((await fileRow(fileId))?.deletedAt).toBeNull()
    const redirect = await openStable(stable)
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('Location')).toContain('/api/storage/attachments/')
  })

  it('returns an empty list for a comment without files, and files on a reply in the tree', async () => {
    const parent = await createCommentVia({ content: 'Plain.' })
    expect(parent.data.attachments).toEqual([])
    const fileId = await uploadFile('reply.txt', 'r')
    const reply = await createCommentVia({
      content: 'With a file.',
      parentId: parent.data.id,
      attachments: [{ fileId }],
    })
    const [root] = await listComments()
    expect(root!.attachments).toEqual([])
    expect(root!.replies![0]!.attachments.map((a) => a.url)).toEqual([
      `/api/files/comment/${reply.data.id}/${fileId}`,
    ])
  })

  it('PATCH: omitted keeps, re-sending the same set changes nothing, [] clears', async () => {
    const a = await uploadFile('a.txt', 'a')
    const b = await uploadFile('b.txt', 'b')
    const created = await createCommentVia({ content: 'One.', attachments: [{ fileId: a }] })
    const commentId = created.data.id

    const kept = await patchComment(commentId, { content: 'Two.' })
    expect(kept.status).toBe(200)
    expect(kept.data.attachments.map((x) => x.fileId)).toEqual([a])

    const grown = await patchComment(commentId, {
      content: 'Two.',
      attachments: [{ fileId: a }, { fileId: b }],
    })
    expect(grown.data.attachments.map((x) => x.fileId)).toEqual([a, b])
    const same = await patchComment(commentId, {
      content: 'Two.',
      attachments: [{ fileId: a }, { fileId: b }],
    })
    expect(same.data.attachments).toEqual(grown.data.attachments)

    const cleared = await patchComment(commentId, { content: 'Two.', attachments: [] })
    expect(cleared.data.attachments).toEqual([])
    expect((await getComment(commentId)).data.attachments).toEqual([])
    // Dropped files lose their owner; the sweep removes them.
    expect((await fileRow(a))?.commentId).toBeNull()
    await sweepFileRetention({ now: new Date(Date.now() + 2 * DAY) })
    expect((await fileRow(a))?.deletedAt).not.toBeNull()
  })

  it('refuses more than 10 files, and a bad file writes no comment', async () => {
    const eleven = Array.from({ length: 11 }, () => ({ fileId: createId('file') }))
    const tooMany = await createCommentVia({ content: 'Many.', attachments: eleven })
    expect(tooMany.status).toBe(400)
    // Refused for the count, before any file is looked up.
    expect(JSON.stringify(tooMany.error)).toMatch(/too (many|big)|at most 10|max 10|<=10/i)
    const ten = eleven.slice(1)
    const missingTen = await createCommentVia({ content: 'Ten.', attachments: ten })
    expect(JSON.stringify(missingTen.error)).not.toEqual(JSON.stringify(tooMany.error))

    const missing = await createCommentVia({
      content: 'Ghost.',
      attachments: [{ fileId: createId('file') }],
    })
    expect(missing.status).toBe(400)
    expect(await testDb.select().from(postComments).where(eq(postComments.postId, postId))).toEqual(
      []
    )
    expect(eventsOf('comment.created')).toEqual([])
  })

  it('a bad file on PATCH changes nothing: not the words, not the files', async () => {
    const a = await uploadFile('a.txt', 'a')
    const created = await createCommentVia({ content: 'Before.', attachments: [{ fileId: a }] })
    const refused = await patchComment(created.data.id, {
      content: 'After.',
      attachments: [{ fileId: createId('file') }],
    })
    expect(refused.status).toBe(400)
    const read = await getComment(created.data.id)
    expect(read.data.content).toBe('Before.')
    expect(read.data.attachments.map((x) => x.fileId)).toEqual([a])
  })

  it('never hands a client a storage key or a storage link', async () => {
    const fileId = await uploadFile('shot.png', 'not really a png')
    const created = await createCommentVia({ content: 'Shot.', attachments: [{ fileId }] })
    const commentId = created.data.id as PostCommentId
    const row = (await fileRow(fileId))!
    const thumbKey = `${row.storageKey}.thumb.webp`
    const [stored] = await testDb.select().from(postComments).where(eq(postComments.id, commentId))
    await testDb
      .update(postComments)
      .set({
        attachments: stored!.attachments!.map((a) => ({
          ...a,
          preview: { thumbKey, width: 4 },
        })),
      })
      .where(eq(postComments.id, commentId))

    const stable = `/api/files/comment/${commentId}/${fileId}`
    const { getCommentsWithReplies, getPaginatedCommentsWithReplies } =
      await import('@/lib/server/domains/posts/post.query')
    const { getCommentById, getCommentsByPost, commentForClient } =
      await import('@/lib/server/domains/comments/comment.query')
    const { userEditComment } = await import('@/lib/server/domains/comments/comment.permissions')
    const detail = await getPublicPostDetail(postId, ANONYMOUS)
    const edited = await userEditComment(commentId, 'Shot, again.', {
      principalId: adminPrincipalId,
      role: 'admin',
    })
    const shapes = {
      api: (await getComment(commentId)).data,
      list: await listComments(),
      patched: (await patchComment(commentId, { content: 'Shot.' })).data,
      tree: await getCommentsWithReplies(postId),
      page: (await getPaginatedCommentsWithReplies(postId)).comments,
      byPost: await getCommentsByPost(postId),
      byId: await getCommentById(commentId),
      portal: detail!.comments,
      // What the portal's and the widget's own writes answer with.
      edited: commentForClient(edited),
    }
    for (const [name, shape] of Object.entries(shapes)) {
      const text = JSON.stringify(shape)
      expect(text, name).not.toContain('thumbKey')
      expect(text, name).not.toContain('attachments/')
      expect(text, name).not.toContain('read=')
      expect(text, name).toContain(stable)
    }
    expect(detail!.comments[0]!.attachments).toEqual([
      {
        fileId,
        url: stable,
        name: 'shot.png',
        contentType: row.contentType,
        size: row.size,
        family: row.family,
        preview: { width: 4, thumbUrl: `${stable}?v=thumb` },
      },
    ])
  })

  it('shows a deleted comment without its files', async () => {
    const fileId = await uploadFile('gone.txt', 'g')
    const parent = await createCommentVia({ content: 'Parent.', attachments: [{ fileId }] })
    await createCommentVia({ content: 'Reply.', parentId: parent.data.id })
    await handlers(CommentRoute).DELETE!({
      request: new Request(`${ORIGIN}/api/v1/comments/${parent.data.id}`, {
        method: 'DELETE',
        headers: json(adminToken),
      }),
      params: { commentId: parent.data.id },
    })
    const detail = await getPublicPostDetail(postId, ANONYMOUS)
    expect(detail!.comments[0]!.deletedAt).not.toBeNull()
    expect(detail!.comments[0]!.attachments).toEqual([])
  })

  it('keeps the files of a comment held for review from a visitor: the thread, the viewer links, the stable link', async () => {
    const fileId = await uploadFile('held.txt', 'h')
    const created = await createCommentVia({ content: 'Held.', attachments: [{ fileId }] })
    const commentId = created.data.id as PostCommentId
    await testDb
      .update(postComments)
      .set({ moderationState: 'pending' })
      .where(eq(postComments.id, commentId))

    const detail = await getPublicPostDetail(postId, ANONYMOUS)
    expect(detail!.comments).toEqual([])
    expect(JSON.stringify(detail)).not.toContain(fileId)

    // Neither the viewer's links nor the stable link serve them to a visitor.
    reader.actor = null
    const { ownerAttachmentLinksForRequest } =
      await import('@/lib/server/domains/files/files.owner-route')
    expect(await ownerAttachmentLinksForRequest({ commentId }, 'session')).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    })
    const res = await handlers(CommentFileRoute).GET!({
      request: new Request(`${ORIGIN}/api/files/comment/${commentId}/${fileId}`),
      params: { commentId, fileId },
    })
    expect(res.status).toBe(404)
  })

  it('carries the files on comment.created and comment.updated, by stable link', async () => {
    const a = await uploadFile('a.txt', 'a')
    const created = await createCommentVia({ content: 'Event.', attachments: [{ fileId: a }] })
    const commentId = created.data.id
    const expected = [
      {
        fileId: a,
        name: 'a.txt',
        contentType: 'text/plain',
        size: 1,
        family: 'text',
        url: `/api/files/comment/${commentId}/${a}`,
      },
    ]
    expect(eventsOf('comment.created')).toMatchObject([{ comment: { attachments: expected } }])

    await patchComment(commentId, { content: 'Event, edited.' })
    await patchComment(commentId, { content: 'Event, edited.', attachments: [] })
    // Edits announce themselves after the answer.
    await vi.waitFor(() =>
      expect(eventsOf('comment.updated')).toMatchObject([
        { comment: { attachments: expected } },
        { comment: { attachments: [] } },
      ])
    )
    expect(JSON.stringify(events.sent)).not.toContain('read=')
    expect(JSON.stringify(events.sent)).not.toContain('attachments/')
  })

  it('carries the files on post.created, and names them on post.updated', async () => {
    const fileId = await uploadFile('p.txt', 'p')
    const res = await handlers(PostsRoute).POST!({
      request: new Request(`${ORIGIN}/api/v1/posts`, {
        method: 'POST',
        headers: json(adminToken),
        body: JSON.stringify({ boardId: board, title: 'Filed', attachments: [{ fileId }] }),
      }),
      params: {},
    })
    const id = ((await res.json()) as { data: { id: string } }).data.id
    expect(eventsOf('post.created')).toMatchObject([
      {
        post: {
          id,
          attachments: [
            {
              fileId,
              name: 'p.txt',
              contentType: 'text/plain',
              size: 1,
              family: 'text',
              url: `/api/files/post/${id}/${fileId}`,
            },
          ],
        },
      },
    ])

    const { Route: PostRoute } = await import('../../v1/posts/$postId')
    await handlers(PostRoute).PATCH!({
      request: new Request(`${ORIGIN}/api/v1/posts/${id}`, {
        method: 'PATCH',
        headers: json(adminToken),
        body: JSON.stringify({ attachments: [] }),
      }),
      params: { postId: id },
    })
    // Edits announce themselves after the answer.
    await vi.waitFor(() =>
      expect(eventsOf('post.updated')).toMatchObject([{ changedFields: ['attachments'] }])
    )
  })

  it('carries the files when a held comment or post is published', async () => {
    const fileId = await uploadFile('held.txt', 'h')
    const created = await createCommentVia({ content: 'Held.', attachments: [{ fileId }] })
    events.sent.length = 0
    const { announcePublishedComment } =
      await import('@/lib/server/domains/comments/comment.announce')
    await announcePublishedComment(created.data.id as PostCommentId)
    expect(eventsOf('comment.created')).toMatchObject([
      {
        comment: {
          attachments: [{ fileId, url: `/api/files/comment/${created.data.id}/${fileId}` }],
        },
      },
    ])

    const postFile = await uploadFile('held-post.txt', 'h')
    const res = await handlers(PostsRoute).POST!({
      request: new Request(`${ORIGIN}/api/v1/posts`, {
        method: 'POST',
        headers: json(adminToken),
        body: JSON.stringify({
          boardId: board,
          title: 'Held',
          attachments: [{ fileId: postFile }],
        }),
      }),
      params: {},
    })
    const id = ((await res.json()) as { data: { id: PostId } }).data.id
    events.sent.length = 0
    const { announcePublishedPost } = await import('@/lib/server/domains/posts/post.announce')
    await announcePublishedPost(id)
    expect(eventsOf('post.created')).toMatchObject([
      { post: { attachments: [{ fileId: postFile, url: `/api/files/post/${id}/${postFile}` }] } },
    ])
  })
})
