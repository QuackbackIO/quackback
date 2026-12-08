/**
 * Files on posts, end to end through the public API: upload, attach on create
 * and update, read back, the retention sweep, and the stable link a reader
 * follows to the bytes.
 *
 * Real Postgres (rolled back per test), real API keys and permission
 * resolution, the real route handlers (POST /v1/files, /v1/posts, the stable
 * link and the storage route) and the real link signer. The object store is
 * an in-memory map; the session behind the stable link is a variable.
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
  type RoleId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  files,
  permissions as permissionsTable,
  postComments,
  posts,
  postStatuses,
  principal,
  rolePermissions,
  roles,
  MODERATION_STATES,
  session as sessionTable,
  user,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { Actor } from '@/lib/server/policy'
import { isSafeCallbackUrl } from '@/lib/shared/routing'
import { safeHandoffReturnTo } from '@/lib/shared/section-handoff'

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
  return { ...actual, getPortalConfig: async () => DEFAULT_PORTAL_CONFIG }
})
vi.mock('@/lib/server/events/process', () => ({ processEvent: async () => undefined }))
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
/** Runs once, after the next copy: what happens between the check and the write. */
let afterNextCopy: (() => Promise<void>) | null = null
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
      const hook = afterNextCopy
      afterNextCopy = null
      await hook?.()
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

/**
 * Who the stable link's cookie session resolves to (null is no cookie), whether
 * the portal lets the request in, and the headers of the request being served.
 * The widget's Bearer session is not faked: it is a row in the session table.
 */
const reader = vi.hoisted(() => ({
  actor: null as unknown,
  portal: { granted: true } as { granted: boolean },
  headers: new Headers(),
}))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => reader.headers,
}))
vi.mock('@/lib/server/functions/workspace', () => ({
  getSettings: async () => ({ id: 'workspace_01', slug: 'acme', name: 'Acme' }),
}))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()
  return {
    ...actual,
    hasAuthCredentials: () => reader.actor !== null || reader.headers.has('authorization'),
    getOptionalAuth: async () => (reader.actor ? { marker: 'session' } : null),
    policyActorFromAuth: async (auth: { marker?: string } | null) =>
      auth?.marker === 'session' ? reader.actor : actual.policyActorFromAuth(auth as never),
  }
})
vi.mock('@/lib/server/functions/portal-access', () => ({
  resolvePortalAccessForRequest: async () => reader.portal,
}))
/**
 * Which host the request reached: the primary domain (null) or a section's own
 * host, whose origin it is. Sessions are host-only, so a reader signed in on
 * the primary domain arrives at a section host signed out.
 */
const hostState = vi.hoisted(() => ({ sectionOrigin: null as string | null }))
vi.mock('@/lib/server/domains/settings/section-links', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/section-links')>()
  return {
    ...actual,
    sectionHostOrigin: async () => hostState.sectionOrigin,
    getSignInSectionOrigins: async () =>
      (await import('@/lib/shared/section-links')).allOnPrimary('https://example.com'),
  }
})

const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
const { updateMemberRole } = await import('@/lib/server/domains/principals/principal.service')
const { sweepFileRetention } = await import('@/lib/server/domains/files/files.retention')
const { softDeletePost } = await import('@/lib/server/domains/posts/post.user-actions')
const { getPublicUrlOrNull } = await import('@/lib/server/storage/s3')
const { getPublicPostDetail } = await import('@/lib/server/domains/posts/post.public.detail')
const { freshOwnerAttachments } = await import('@/lib/server/domains/files/files.links')
const { ownerAttachmentLinksForRequest } =
  await import('@/lib/server/domains/files/files.owner-route')
const { prepareAttachments, attachFilesToComment, attachFilesToPost } =
  await import('@/lib/server/domains/files/files.attach')
const { handleStorageGet } = await import('../../storage/$')
const { Route: FilesRoute } = await import('../../v1/files/index')
const { Route: PostsRoute } = await import('../../v1/posts/index')
const { Route: PostRoute } = await import('../../v1/posts/$postId')
const { Route: PostFileRoute } = await import('../post.$postId.$fileId')
const { Route: CommentFileRoute } = await import('../comment.$commentId.$fileId')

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
const TEAM_ONLY = { ...DEFAULT_BOARD_ACCESS, view: 'team' as const }

let adminToken = ''
let publicBoard: BoardId
let teamBoard: BoardId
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

/** A key whose teammate is on a custom role holding exactly `granted`. */
async function keyWith(granted: PermissionKey[], scopes = ['read:feedback', 'write:feedback']) {
  const mate = await seedUser('admin')
  const manager = await seedUser('admin')
  const { plainTextKey } = await createApiKey({ name: 'Bot', scopes } as never, mate.principalId)
  const roleId = createId('role') as RoleId
  await testDb.insert(roles).values({ id: roleId, key: roleId, name: 'Narrow', isSystem: false })
  for (const key of granted) {
    const [row] = await testDb
      .select({ id: permissionsTable.id })
      .from(permissionsTable)
      .where(eq(permissionsTable.key, key))
      .limit(1)
    await testDb.insert(rolePermissions).values({ roleId, permissionId: row!.id })
  }
  await updateMemberRole(mate.principalId, 'member', manager.principalId, null, undefined, {
    assignRoleId: roleId,
    granterPermissions: ALL_PERMISSIONS,
    granterRole: 'admin',
  })
  return plainTextKey
}

const bearer = (token: string | null): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {}

async function uploadFile(name: string, body: string, token = adminToken) {
  const res = await handlers(FilesRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: bearer(token),
      body: new TextEncoder().encode(body),
    }),
    params: {},
  })
  const json = (await res.json()) as { data?: { fileId: string; expiresAt: string } }
  return { status: res.status, fileId: json.data?.fileId ?? '', expiresAt: json.data?.expiresAt }
}

async function createPostVia(body: Record<string, unknown>, token = adminToken) {
  const res = await handlers(PostsRoute).POST!({
    request: new Request(`${ORIGIN}/api/v1/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(body),
    }),
    params: {},
  })
  return { status: res.status, json: (await res.json()) as { data: ApiPost; error?: ApiError } }
}

async function patchPost(postId: string, body: Record<string, unknown>, token = adminToken) {
  const res = await handlers(PostRoute).PATCH!({
    request: new Request(`${ORIGIN}/api/v1/posts/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...bearer(token) },
      body: JSON.stringify(body),
    }),
    params: { postId },
  })
  return { status: res.status, json: (await res.json()) as { data: ApiPost; error?: ApiError } }
}

async function getPost(postId: string, token = adminToken) {
  const res = await handlers(PostRoute).GET!({
    request: new Request(`${ORIGIN}/api/v1/posts/${postId}`, { headers: bearer(token) }),
    params: { postId },
  })
  return ((await res.json()) as { data: ApiPost }).data
}

interface ApiAttachment {
  fileId: string
  name: string
  contentType: string
  size: number
  family: string
  url: string
}
interface ApiPost {
  id: string
  attachments: ApiAttachment[]
}
interface ApiError {
  code: string
  message: string
}

/** Follow a post's stable file link as `token` (or the session in `reader`). */
function openStable(url: string, token: string | null = null) {
  const { pathname } = new URL(url, ORIGIN)
  const [, , , kind, ownerId, fileId] = pathname.split('/')
  const request = new Request(new URL(url, ORIGIN), { headers: bearer(token) })
  reader.headers = request.headers
  return kind === 'post'
    ? handlers(PostFileRoute).GET!({ request, params: { postId: ownerId!, fileId: fileId! } })
    : handlers(CommentFileRoute).GET!({
        request,
        params: { commentId: ownerId!, fileId: fileId! },
      })
}

const storageGet = (location: string) =>
  handleStorageGet({ request: new Request(new URL(location, ORIGIN)) })

/** A comment on `postId` carrying one uploaded file; returns the file's stable link. */
async function seedCommentFile(
  postId: PostId,
  principalId: PrincipalId,
  values: { isPrivate?: boolean; moderationState?: (typeof MODERATION_STATES)[number] } = {}
) {
  const file = await uploadFile('reply.txt', 'words')
  const commentId = createId('post_comment') as PostCommentId
  await testDb
    .insert(postComments)
    .values({ id: commentId, postId, principalId, content: 'See file', ...values })
  const prepared = await prepareAttachments(
    [{ fileId: file.fileId }],
    { canAttachAnyFile: true },
    null
  )
  await testDb.transaction((tx) => attachFilesToComment(tx, prepared, commentId))
  return `/api/files/comment/${commentId}/${file.fileId}`
}

async function fileRow(id: string) {
  const [row] = await testDb
    .select()
    .from(files)
    .where(eq(files.id, id as FileId))
  return row
}

beforeEach(async () => {
  await fixture.begin()
  bucket.clear()
  copies.length = 0
  reader.actor = null
  reader.portal = { granted: true }
  reader.headers = new Headers()
  hostState.sectionOrigin = null
  afterNextCopy = null
  publicBoard = createId('board') as BoardId
  teamBoard = createId('board') as BoardId
  await testDb.insert(boards).values([
    { id: publicBoard, name: 'Feedback', slug: String(publicBoard), access: DEFAULT_BOARD_ACCESS },
    { id: teamBoard, name: 'Internal', slug: String(teamBoard), access: TEAM_ONLY },
  ])
  const open = createId('post_status') as PostStatusId
  await testDb
    .insert(postStatuses)
    .values({ id: open, name: 'Open', slug: `open-${open}`, isDefault: true })
  done = createId('post_status') as PostStatusId
  await testDb
    .insert(postStatuses)
    .values({ id: done, name: 'Done', slug: `done-${done}`, category: 'complete' })
  const admin = await seedUser('admin')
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

describe.skipIf(!fixture.available)('files on posts through the API', () => {
  it("keeps the reporter's file: uploaded, attached, swept at +2 days, read at +32 days", async () => {
    const file = await uploadFile('diagnostics.txt', 'cpu: fine\nmemory: fine\n')
    expect(file.status).toBe(201)
    // The upload says when an unattached file goes.
    const expiresIn = new Date(file.expiresAt!).getTime() - Date.now()
    expect(expiresIn).toBeGreaterThan(DAY - 60_000)
    expect(expiresIn).toBeLessThanOrEqual(DAY)

    const created = await createPostVia({
      boardId: publicBoard,
      title: 'Crash on start',
      content: 'Diagnostics attached.',
      attachments: [{ fileId: file.fileId }],
    })
    expect(created.status).toBe(201)
    const postId = created.json.data.id
    const stable = `/api/files/post/${postId}/${file.fileId}`
    expect(created.json.data.attachments).toEqual([
      {
        fileId: file.fileId,
        name: 'diagnostics.txt',
        contentType: 'text/plain',
        size: 23,
        family: 'text',
        url: stable,
      },
    ])
    const dayZeroLink = (await openStable(stable)).headers.get('Location')!

    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start + 2 * DAY)
    await sweepFileRetention({ now: new Date() })
    expect((await fileRow(file.fileId))?.deletedAt).toBeNull()
    expect((await getPost(postId)).attachments.map((a) => a.url)).toEqual([stable])

    vi.setSystemTime(start + 32 * DAY)
    await sweepFileRetention({ now: new Date() })
    // An anonymous reader of a public post follows the same link a month on.
    const redirect = await openStable(stable)
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('Cache-Control')).toBe('private, no-store')
    const location = redirect.headers.get('Location')!
    expect(location).toContain('/api/storage/attachments/')
    // About five minutes, not a month.
    const exp = Number(new URL(location, ORIGIN).searchParams.get('exp'))
    expect(exp - Date.now()).toBeGreaterThan(4 * 60_000)
    expect(exp - Date.now()).toBeLessThanOrEqual(5 * 60_000)

    const served = await storageGet(`${location}&proxy=1`)
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('cpu: fine\nmemory: fine\n')
    // The link handed out on day 0 stopped working long before.
    expect((await storageGet(`${dayZeroLink}&proxy=1`)).status).toBe(403)
  })

  it('refuses an anonymous reader on a team board and allows one on a public board', async () => {
    const a = await uploadFile('a.txt', 'public')
    const b = await uploadFile('b.txt', 'private')
    const open = await createPostVia({
      boardId: publicBoard,
      title: 'Public',
      attachments: [{ fileId: a.fileId }],
    })
    const closed = await createPostVia({
      boardId: teamBoard,
      title: 'Internal',
      attachments: [{ fileId: b.fileId }],
    })
    expect((await openStable(open.json.data.attachments[0]!.url)).status).toBe(302)
    const refused = await openStable(closed.json.data.attachments[0]!.url)
    expect(refused.status).toBe(404)
    expect(refused.headers.get('Location')).toBeNull()

    // A signed-in portal user is no more entitled to a team board.
    const visitor = await seedUser('user')
    reader.actor = {
      principalId: visitor.principalId,
      role: 'user',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(),
    } satisfies Actor
    expect((await openStable(closed.json.data.attachments[0]!.url)).status).toBe(404)
    expect((await openStable(open.json.data.attachments[0]!.url)).status).toBe(302)

    // A private portal answers nobody it has not let in.
    reader.actor = null
    reader.portal = { granted: false }
    expect((await openStable(open.json.data.attachments[0]!.url)).status).toBe(404)
  })

  it('reads a team-board file with a key that holds post.view_private, and not without', async () => {
    const file = await uploadFile('b.txt', 'private')
    const closed = await createPostVia({
      boardId: teamBoard,
      title: 'Internal',
      attachments: [{ fileId: file.fileId }],
    })
    const url = closed.json.data.attachments[0]!.url

    const withPermission = await keyWith([PERMISSIONS.POST_VIEW_PRIVATE])
    expect((await openStable(url, withPermission)).status).toBe(302)

    // Still a teammate's key, on a published post: only the permission differs.
    const without = await keyWith([PERMISSIONS.POST_CREATE])
    expect((await openStable(url, without)).status).toBe(404)

    // The permission without the scope that carries it is not enough either.
    const unscoped = await keyWith([PERMISSIONS.POST_VIEW_PRIVATE], ['write:chat'])
    expect((await openStable(url, unscoped)).status).toBe(404)

    // A key that is not one is refused outright, never treated as signed out.
    expect((await openStable(url, 'qb_' + '0'.repeat(48))).status).toBe(401)
  })

  it('only serves a file the post carries', async () => {
    const mine = await uploadFile('mine.txt', 'mine')
    const other = await uploadFile('other.txt', 'other')
    const post = await createPostVia({
      boardId: publicBoard,
      title: 'One',
      attachments: [{ fileId: mine.fileId }],
    })
    const elsewhere = await createPostVia({
      boardId: teamBoard,
      title: 'Two',
      attachments: [{ fileId: other.fileId }],
    })
    // A team-board file is not reachable through a public post's link.
    const crossed = `/api/files/post/${post.json.data.id}/${other.fileId}`
    expect((await openStable(crossed)).status).toBe(404)
    expect((await openStable(`/api/files/post/${post.json.data.id}/not-a-file`)).status).toBe(404)
    expect((await openStable(`/api/files/post/nope/${mine.fileId}`)).status).toBe(404)
    expect(elsewhere.status).toBe(201)

    // Deleted posts stop serving their files.
    await softDeletePost(post.json.data.id as PostId, {
      principalId: (await seedUser('admin')).principalId,
      role: 'admin',
    })
    expect((await openStable(post.json.data.attachments[0]!.url)).status).toBe(404)
  })

  it('PATCH: omitted keeps, re-sending the same set changes nothing, [] clears', async () => {
    const x = await uploadFile('x.txt', 'x')
    const post = await createPostVia({
      boardId: publicBoard,
      title: 'Has a file',
      attachments: [{ fileId: x.fileId }],
    })
    const postId = post.json.data.id
    const keyBefore = (await fileRow(x.fileId))!.storageKey
    expect(keyBefore.startsWith('attachments/')).toBe(true)
    const copiesBefore = copies.length

    const titled = await patchPost(postId, { title: 'Renamed' })
    expect(titled.status).toBe(200)
    expect(titled.json.data.attachments.map((a) => a.fileId)).toEqual([x.fileId])
    expect((await getPost(postId)).attachments.map((a) => a.fileId)).toEqual([x.fileId])

    const resent = await patchPost(postId, { attachments: [{ fileId: x.fileId }] })
    expect(resent.status).toBe(200)
    expect(resent.json.data.attachments.map((a) => a.fileId)).toEqual([x.fileId])
    expect(copies.length).toBe(copiesBefore)
    expect((await fileRow(x.fileId))!.storageKey).toBe(keyBefore)

    const cleared = await patchPost(postId, { attachments: [] })
    expect(cleared.status).toBe(200)
    expect(cleared.json.data.attachments).toEqual([])
    expect((await getPost(postId)).attachments).toEqual([])
    expect((await fileRow(x.fileId))!.postId).toBeNull()
    expect((await openStable(`/api/files/post/${postId}/${x.fileId}`)).status).toBe(404)
  })

  it('PATCH with only attachments needs post.edit, and a bad file changes nothing', async () => {
    const x = await uploadFile('x.txt', 'x')
    const post = await createPostVia({ boardId: publicBoard, title: 'Plain' })
    const postId = post.json.data.id
    expect(post.json.data.attachments).toEqual([])

    const viewer = await keyWith([PERMISSIONS.POST_VIEW_PRIVATE])
    expect((await patchPost(postId, { attachments: [{ fileId: x.fileId }] }, viewer)).status).toBe(
      403
    )

    const unknown = await patchPost(postId, {
      title: 'Never applied',
      attachments: [{ fileId: createId('file') }],
    })
    expect(unknown.status).toBe(400)
    expect(unknown.json.error?.code).toBe('VALIDATION_ERROR')
    const [row] = await testDb
      .select()
      .from(posts)
      .where(eq(posts.id, postId as PostId))
    expect(row!.title).toBe('Plain')

    // Eleven files that could each be attached: only the count is wrong.
    const eleven = []
    for (let i = 0; i < 11; i++)
      eleven.push({ fileId: (await uploadFile(`f${i}.txt`, 'f')).fileId })
    const tooMany = await patchPost(postId, { attachments: eleven })
    expect(tooMany.status).toBe(400)
    expect(JSON.stringify(tooMany.json)).toContain('Too many attachments (max 10)')
    expect((await patchPost(postId, { attachments: eleven.slice(0, 10) })).status).toBe(200)
    const created = await createPostVia({
      boardId: publicBoard,
      title: 'Many',
      attachments: eleven,
    })
    expect(created.status).toBe(400)
    expect(JSON.stringify(created.json)).toContain('Too many attachments (max 10)')

    const ok = await patchPost(postId, { attachments: [{ fileId: x.fileId }] })
    expect(ok.status).toBe(200)
    expect(ok.json.data.attachments.map((a) => a.fileId)).toEqual([x.fileId])
  })

  it('PATCH with a status, a comment and files: all three land, or none when a file is bad', async () => {
    const x = await uploadFile('x.txt', 'x')
    const post = await createPostVia({ boardId: publicBoard, title: 'Shipping' })
    const postId = post.json.data.id as PostId
    const commentsOnPost = () =>
      testDb.select().from(postComments).where(eq(postComments.postId, postId))

    const refused = await patchPost(postId, {
      statusId: done,
      comment: 'Shipped',
      attachments: [{ fileId: createId('file') }],
    })
    expect(refused.status).toBe(400)
    expect(await commentsOnPost()).toEqual([])
    const [before] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(before!.statusId).not.toBe(done)

    const ok = await patchPost(postId, {
      statusId: done,
      comment: 'Shipped',
      attachments: [{ fileId: x.fileId }],
    })
    expect(ok.status).toBe(200)
    expect(ok.json.data.attachments.map((a) => a.fileId)).toEqual([x.fileId])
    expect(await commentsOnPost()).toHaveLength(1)
    const [after] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(after!.statusId).toBe(done)
    expect((await fileRow(x.fileId))!.postId).toBe(postId)
  })

  it('says FILE_EXPIRED when the upload was swept before it was attached', async () => {
    const x = await uploadFile('x.txt', 'x')
    await sweepFileRetention({ now: new Date(Date.now() + 2 * DAY) })
    const res = await createPostVia({
      boardId: publicBoard,
      title: 'Late',
      attachments: [{ fileId: x.fileId }],
    })
    expect(res.status).toBe(400)
    expect(res.json.error?.code).toBe('FILE_EXPIRED')
    expect(await testDb.select().from(posts).where(eq(posts.title, 'Late'))).toEqual([])
  })

  it('never hands a client a storage key or a storage link', async () => {
    const x = await uploadFile('shot.png', 'not really a png')
    const post = await createPostVia({
      boardId: publicBoard,
      title: 'With a preview',
      attachments: [{ fileId: x.fileId }],
    })
    const postId = post.json.data.id as PostId
    // What the preview job leaves on the file and on the post.
    const row = (await fileRow(x.fileId))!
    const thumbKey = `${row.storageKey}.thumb.webp`
    const renditionKey = `${row.storageKey}.rendition.webp`
    bucket.set(thumbKey, { bytes: new Uint8Array([1]), contentType: 'image/webp' })
    bucket.set(renditionKey, { bytes: new Uint8Array([2]), contentType: 'image/webp' })
    await testDb
      .update(files)
      .set({ meta: { thumbKey, renditionKey, width: 4 } })
      .where(eq(files.id, row.id))
    const [stored] = await testDb.select().from(posts).where(eq(posts.id, postId))
    await testDb
      .update(posts)
      .set({
        attachments: stored!.attachments!.map((a) => ({
          ...a,
          preview: { thumbKey, renditionKey, width: 4 },
        })),
      })
      .where(eq(posts.id, postId))

    const stable = `/api/files/post/${postId}/${x.fileId}`
    const api = JSON.stringify(await getPost(postId))
    const detail = await getPublicPostDetail(postId, {
      principalId: null,
      role: null,
      principalType: 'anonymous',
      segmentIds: new Set(),
      permissions: new Set(),
    })
    const patched = JSON.stringify((await patchPost(postId, { title: 'Again' })).json)
    const listed = await handlers(PostsRoute).GET!({
      request: new Request(`${ORIGIN}/api/v1/posts`, { headers: bearer(adminToken) }),
      params: {},
    })
    const list = JSON.stringify(await listed.json())
    // What the admin's and the portal's own writes answer with: the row, serialized.
    const { getPostWithDetails } = await import('@/lib/server/domains/posts/post.query')
    const { listInboxPosts } = await import('@/lib/server/domains/posts/post.inbox')
    const adminDetail = JSON.stringify(await getPostWithDetails(postId))
    const inbox = JSON.stringify((await listInboxPosts({ limit: 10 })).items)
    for (const shape of [api, JSON.stringify(detail), patched, list, adminDetail, inbox]) {
      expect(shape).not.toContain('thumbKey')
      expect(shape).not.toContain('renditionKey')
      expect(shape).not.toContain('attachments/')
      expect(shape).not.toContain('read=')
      expect(shape).toContain(stable)
    }
    expect(detail!.attachments).toEqual([
      {
        fileId: x.fileId,
        url: stable,
        name: 'shot.png',
        contentType: row.contentType,
        size: row.size,
        family: row.family,
        preview: { width: 4, thumbUrl: `${stable}?v=thumb`, renditionUrl: `${stable}?v=rendition` },
      },
    ])

    // The variants resolve to the derived objects, not the original.
    const thumb = await openStable(`${stable}?v=thumb`)
    expect(new URL(thumb.headers.get('Location')!, ORIGIN).pathname).toBe(
      `/api/storage/${thumbKey}`
    )
    const rendition = await openStable(`${stable}?v=rendition`)
    expect(new URL(rendition.headers.get('Location')!, ORIGIN).pathname).toBe(
      `/api/storage/${renditionKey}`
    )
    expect((await openStable(`${stable}?v=other`)).status).toBe(404)

    // The viewer's links are minted for a reader who may see the post, per file.
    const fresh = await freshOwnerAttachments({ postId }, detailActor())
    expect(fresh[0]!.url).toContain(`/api/storage/${row.storageKey}?read=`)
    expect(fresh[0]!.preview?.thumbUrl).toContain(`/api/storage/${thumbKey}?read=`)
    expect(JSON.stringify(fresh)).not.toContain('thumbKey')
  })

  it('serves an svg, html or xml attachment as a download, never as a page', async () => {
    const risky = [
      ['pic.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ['page.html', '<!doctype html><html><script>alert(1)</script></html>'],
      ['feed.xml', '<?xml version="1.0"?><a xmlns:h="http://www.w3.org/1999/xhtml"/>'],
    ] as const
    for (const [name, body] of risky) {
      const file = await uploadFile(name, body)
      expect(file.status, name).toBe(201)
      const post = await createPostVia({
        boardId: publicBoard,
        title: name,
        attachments: [{ fileId: file.fileId }],
      })
      const redirect = await openStable(post.json.data.attachments[0]!.url)
      const location = redirect.headers.get('Location')!
      expect(location, name).toContain('/api/storage/attachments/')

      // Streamed through this origin.
      const proxied = await storageGet(`${location}&proxy=1`)
      expect(proxied.status, name).toBe(200)
      expect(proxied.headers.get('Content-Disposition'), name).toMatch(/^attachment/)
      expect(proxied.headers.get('X-Content-Type-Options'), name).toBe('nosniff')
      expect(proxied.headers.get('Content-Security-Policy'), name).toContain('sandbox')

      // Redirected to the bucket: presigned as a download, with no inline type.
      const redirected = await storageGet(location)
      expect(redirected.status, name).toBe(302)
      const presigned = new URL(redirected.headers.get('Location')!)
      expect(presigned.searchParams.get('download'), name).toBeTruthy()
      expect(presigned.searchParams.get('type'), name).toBeNull()
    }
  })

  it('passes download and proxy on to the storage link', async () => {
    const file = await uploadFile('notes.txt', 'notes')
    const post = await createPostVia({
      boardId: publicBoard,
      title: 'Notes',
      attachments: [{ fileId: file.fileId }],
    })
    const url = post.json.data.attachments[0]!.url
    const download = new URL(
      (await openStable(`${url}?download=1&filename=evil.html`)).headers.get('Location')!,
      ORIGIN
    )
    expect(download.searchParams.get('download')).toBe('1')
    // The name is the file's own, whatever the link asks for.
    expect(download.searchParams.get('filename')).toBe('notes.txt')
    const proxied = new URL((await openStable(`${url}?proxy=1`)).headers.get('Location')!, ORIGIN)
    expect(proxied.searchParams.get('proxy')).toBe('1')
    // Only proxy=1 asks for the stream, as the sign-in return path keeps only proxy=1.
    for (const query of ['proxy=0', 'proxy', 'proxy=true']) {
      const plain = new URL((await openStable(`${url}?${query}`)).headers.get('Location')!, ORIGIN)
      expect(plain.searchParams.has('proxy')).toBe(false)
    }
  })

  it('serves a comment file under the comment rules', async () => {
    const author = await seedUser('admin')
    const post = await createPostVia({ boardId: publicBoard, title: 'Thread' })
    const postId = post.json.data.id as PostId
    const reply = await seedCommentFile(postId, author.principalId)
    const note = await seedCommentFile(postId, author.principalId, { isPrivate: true })

    expect((await openStable(reply)).status).toBe(302)
    // A private comment is the team's.
    expect((await openStable(note)).status).toBe(404)
    expect((await openStable(note, adminToken)).status).toBe(302)
  })

  it('serves a held, spam or otherwise unpublished comment file to the team, and a held one to its author', async () => {
    const author = await seedUser('user')
    const post = await createPostVia({ boardId: publicBoard, title: 'Thread' })
    const postId = post.json.data.id as PostId
    const asAuthor = {
      principalId: author.principalId,
      role: 'user',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(),
    } satisfies Actor
    const asStranger = { ...asAuthor, principalId: (await seedUser('user')).principalId }

    for (const moderationState of MODERATION_STATES.filter((s) => s !== 'published')) {
      const url = await seedCommentFile(postId, author.principalId, { moderationState })
      reader.actor = null
      expect((await openStable(url)).status, `${moderationState}, signed out`).toBe(404)
      reader.actor = asStranger
      expect((await openStable(url)).status, `${moderationState}, someone else`).toBe(404)
      reader.actor = asAuthor
      expect((await openStable(url)).status, `${moderationState}, its author`).toBe(
        moderationState === 'pending' ? 302 : 404
      )
      reader.actor = null
      expect((await openStable(url, adminToken)).status, `${moderationState}, team`).toBe(302)
    }
  })

  it('refuses a file something else owns unless the sender uploaded it, and says no more than for an unknown file', async () => {
    // A customer's file on a conversation message: attached, not the key's upload.
    const customer = await seedUser('user')
    const onMessage = await uploadFile('contract.txt', 'confidential')
    await testDb
      .update(files)
      .set({ uploadedById: customer.principalId, attachedAt: new Date(), source: 'widget' })
      .where(eq(files.id, onMessage.fileId as FileId))
    // Another key's file on a team-board post.
    const otherKey = await keyWith([PERMISSIONS.POST_CREATE, PERMISSIONS.POST_VIEW_PRIVATE])
    const internal = await uploadFile('plan.txt', 'internal', otherKey)
    const internalPost = await createPostVia(
      { boardId: teamBoard, title: 'Internal', attachments: [{ fileId: internal.fileId }] },
      otherKey
    )
    expect(internalPost.status).toBe(201)

    const unknown = await createPostVia({
      boardId: publicBoard,
      title: 'Unknown',
      attachments: [{ fileId: createId('file') }],
    })
    expect(unknown.status).toBe(400)
    const copiesBefore = copies.length
    for (const fileId of [onMessage.fileId, internal.fileId]) {
      const res = await createPostVia({
        boardId: publicBoard,
        title: 'Leak',
        attachments: [{ fileId }],
      })
      expect(res.status).toBe(400)
      expect(res.json.error).toEqual(unknown.json.error)
      const existing = await createPostVia({ boardId: publicBoard, title: 'Plain' })
      const patched = await patchPost(existing.json.data.id, { attachments: [{ fileId }] })
      expect(patched.status).toBe(400)
      expect(patched.json.error).toEqual(unknown.json.error)
    }
    expect(copies.length).toBe(copiesBefore)
    expect(await testDb.select().from(posts).where(eq(posts.title, 'Leak'))).toEqual([])

    // The uploader may put their own file on a second post: a copy, under a new id.
    const again = await createPostVia(
      { boardId: publicBoard, title: 'Shared on', attachments: [{ fileId: internal.fileId }] },
      otherKey
    )
    expect(again.status).toBe(201)
    expect(again.json.data.attachments).toHaveLength(1)
    expect(again.json.data.attachments[0]!.fileId).not.toBe(internal.fileId)
    expect(again.json.data.attachments[0]!.name).toBe('plan.txt')
    // The first post keeps its own.
    expect((await getPost(internalPost.json.data.id)).attachments[0]!.fileId).toBe(internal.fileId)

    // The conversion path, which checks access to the source itself, may still copy.
    const converted = await prepareAttachments(
      [{ fileId: onMessage.fileId }],
      { canAttachAnyFile: true },
      null,
      { copyFilesOwnedElsewhere: true }
    )
    expect(converted.order).toEqual([onMessage.fileId])
    await converted.discard()
  })

  it('PATCH with a status, a comment and files posts no comment when the files fail to attach', async () => {
    const x = await uploadFile('x.txt', 'x')
    const post = await createPostVia({ boardId: publicBoard, title: 'Shipping' })
    const postId = post.json.data.id as PostId
    // The sweep takes the file after it was checked and copied, before it is written.
    afterNextCopy = async () => {
      await testDb
        .update(files)
        .set({ deletedAt: new Date() })
        .where(eq(files.id, x.fileId as FileId))
    }
    const res = await patchPost(postId, {
      statusId: done,
      comment: 'Shipped',
      attachments: [{ fileId: x.fileId }],
    })
    expect(res.status).toBe(400)
    expect(res.json.error?.code).toBe('FILE_EXPIRED')
    expect(await testDb.select().from(postComments).where(eq(postComments.postId, postId))).toEqual(
      []
    )
    const [row] = await testDb.select().from(posts).where(eq(posts.id, postId))
    expect(row!.statusId).not.toBe(done)
    expect(row!.attachments).toBeNull()
  })

  it("reads an author's own held post through the widget's Bearer session, and nobody else's", async () => {
    const visitor = await seedUser('user')
    const other = await seedUser('user')
    for (const [token, userId] of [
      ['widget-token-author', visitor.userId],
      ['widget-token-other', other.userId],
    ] as const) {
      await testDb.insert(sessionTable).values({
        id: `sess-${token}`,
        token,
        userId,
        scope: 'widget',
        expiresAt: new Date(Date.now() + DAY),
        updatedAt: new Date(),
      })
    }
    const postId = createId('post') as PostId
    await testDb.insert(posts).values({
      id: postId,
      boardId: publicBoard,
      title: 'Held',
      content: '',
      principalId: visitor.principalId,
      moderationState: 'pending',
    })
    const file = await uploadFile('held.txt', 'held')
    const prepared = await prepareAttachments(
      [{ fileId: file.fileId }],
      { canAttachAnyFile: true },
      null
    )
    await testDb.transaction((tx) => attachFilesToPost(tx, prepared, postId))
    const url = `/api/files/post/${postId}/${file.fileId}`

    expect((await openStable(url)).status).toBe(404)
    expect((await openStable(url, 'widget-token-other')).status).toBe(404)
    expect((await openStable(url, 'not-a-session')).status).toBe(404)
    expect((await openStable(url, 'widget-token-author')).status).toBe(302)

    // The viewer's links follow the same reader, and the same portal gate.
    reader.headers = new Headers(bearer('widget-token-author'))
    const mine = await ownerAttachmentLinksForRequest({ postId }, 'widget')
    expect(mine.ok && mine.attachments.map((a) => a.fileId)).toEqual([file.fileId])
    reader.headers = new Headers(bearer('widget-token-other'))
    expect(await ownerAttachmentLinksForRequest({ postId }, 'widget')).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    })
    reader.portal = { granted: false }
    for (const kind of ['widget', 'session'] as const) {
      reader.headers = new Headers(bearer('widget-token-author'))
      expect(await ownerAttachmentLinksForRequest({ postId }, kind)).toEqual({
        ok: false,
        code: 'NOT_FOUND',
      })
    }
  })

  it('takes an upload from a key that can only create posts, and refuses one that can do neither', async () => {
    const poster = await keyWith([PERMISSIONS.POST_CREATE])
    expect((await uploadFile('a.txt', 'a', poster)).status).toBe(201)
    // Editing a post's files needs post.edit, so that uploads too.
    const editor = await keyWith([PERMISSIONS.POST_EDIT])
    expect((await uploadFile('a.txt', 'a', editor)).status).toBe(201)
    const reader = await keyWith([PERMISSIONS.POST_VIEW_PRIVATE])
    expect((await uploadFile('a.txt', 'a', reader)).status).toBe(403)
    // The permission without its write scope uploads nothing.
    const readOnly = await keyWith([PERMISSIONS.POST_CREATE], ['read:feedback'])
    expect((await uploadFile('a.txt', 'a', readOnly)).status).toBe(403)
  })
})

function detailActor(): Actor {
  return {
    principalId: null,
    role: null,
    principalType: 'anonymous',
    segmentIds: new Set(),
    permissions: new Set(),
  }
}

/**
 * A browser opening a stable link, as a link in an email is opened: a page
 * navigation (Accept: text/html), with `headers` as the browser sends them.
 */
function openPage(url: string, headers: Record<string, string> = {}) {
  const { pathname } = new URL(url, ORIGIN)
  const [, , , kind, ownerId, fileId] = pathname.split('/')
  const request = new Request(new URL(url, ORIGIN), {
    headers: { Accept: 'text/html,application/xhtml+xml', ...headers },
  })
  reader.headers = request.headers
  return kind === 'post'
    ? handlers(PostFileRoute).GET!({ request, params: { postId: ownerId!, fileId: fileId! } })
    : handlers(CommentFileRoute).GET!({ request, params: { commentId: ownerId!, fileId: fileId! } })
}

describe.skipIf(!fixture.available)(
  'a signed-out reader opening a file link is asked to sign in',
  () => {
    async function teamBoardFile() {
      const file = await uploadFile('b.txt', 'private')
      const post = await createPostVia({
        boardId: teamBoard,
        title: 'Internal',
        attachments: [{ fileId: file.fileId }],
      })
      return post.json.data.attachments[0]!.url
    }

    it('on the primary domain: the same sign-in redirect for a refused file and an unknown one', async () => {
      const url = await teamBoardFile()
      const unknown = url.replace(/file_[0-9a-z]+$/, createId('file'))
      const unknownPost = url.replace(/post_[0-9a-z]+/, createId('post'))

      const refused = await openPage(url)
      expect(refused.status).toBe(302)
      expect(refused.headers.get('Cache-Control')).toBe('private, no-store')
      const location = refused.headers.get('Location')!
      expect(location).toBe(`/?auth=signin&callbackUrl=${encodeURIComponent(url)}`)
      const callbackUrl = new URL(location, ORIGIN).searchParams.get('callbackUrl')
      expect(isSafeCallbackUrl(callbackUrl)).toBe(true)

      for (const other of [unknown, unknownPost]) {
        const answer = await openPage(other)
        expect(answer.status).toBe(302)
        expect(answer.headers.get('Location')).toBe(
          `/?auth=signin&callbackUrl=${encodeURIComponent(other)}`
        )
      }
    })

    it('on a section host: through the handoff from the primary domain, then sign-in if still signed out', async () => {
      hostState.sectionOrigin = 'https://feedback.example.org'
      const url = await teamBoardFile()

      const first = await openPage(url)
      expect(first.status).toBe(302)
      const handoff = new URL(first.headers.get('Location')!, 'https://feedback.example.org')
      expect(handoff.origin).toBe('https://feedback.example.org')
      expect(handoff.pathname).toBe('/auth/section-handoff')
      expect(handoff.searchParams.get('from')).toBe('example.com')
      const returnTo = handoff.searchParams.get('returnTo')!
      expect(returnTo).toBe(`${url}?signin=1`)
      expect(safeHandoffReturnTo(returnTo)).toBe(returnTo)

      // The handoff lands back on the file. Signed in on the primary domain,
      // the reader now has a session here and is let through.
      reader.actor = {
        principalId: (await seedUser('admin')).principalId,
        role: 'admin',
        principalType: 'user',
        segmentIds: new Set(),
        permissions: new Set(ALL_PERMISSIONS),
      } satisfies Actor
      const landed = await openPage(returnTo, { Cookie: 'better-auth.session_token=x' })
      expect(landed.status).toBe(302)
      expect(landed.headers.get('Location')).toMatch(/\/api\/storage\/attachments\//)

      // Signed out on the primary domain too: asked to sign in, not handed off again.
      reader.actor = null
      const back = await openPage(returnTo)
      expect(back.status).toBe(302)
      expect(back.headers.get('Location')).toBe(
        `/?auth=signin&callbackUrl=${encodeURIComponent(url)}`
      )
    })

    it('an anonymous session counts as signed out', async () => {
      const url = await teamBoardFile()
      reader.actor = {
        principalId: (await seedUser('user')).principalId,
        role: 'user',
        principalType: 'anonymous',
        segmentIds: new Set(),
        permissions: new Set(),
      } satisfies Actor
      const answer = await openPage(url, { Cookie: 'better-auth.session_token=x' })
      expect(answer.status).toBe(302)
      expect(answer.headers.get('Location')).toBe(
        `/?auth=signin&callbackUrl=${encodeURIComponent(url)}`
      )
    })

    it('a signed-in reader who may not see it, an API key, and a request for data get the same 404', async () => {
      const url = await teamBoardFile()
      // A request that is not a page navigation.
      const data = await openStable(url)
      expect(data.status).toBe(404)
      expect(data.headers.get('Location')).toBeNull()

      // An API key without post.view_private, even from a browser.
      const narrow = await keyWith([PERMISSIONS.POST_CREATE])
      const keyed = await openPage(url, { Authorization: `Bearer ${narrow}` })
      expect(keyed.status).toBe(404)

      // A signed-in portal user.
      reader.actor = {
        principalId: (await seedUser('user')).principalId,
        role: 'user',
        principalType: 'user',
        segmentIds: new Set(),
        permissions: new Set(),
      } satisfies Actor
      const refused = await openPage(url, { Cookie: 'better-auth.session_token=x' })
      expect(refused.status).toBe(404)
      expect(refused.headers.get('Location')).toBeNull()
    })

    it('a reader who may see it is sent to the file, as before', async () => {
      const file = await uploadFile('a.txt', 'public')
      const post = await createPostVia({
        boardId: publicBoard,
        title: 'Public',
        attachments: [{ fileId: file.fileId }],
      })
      const answer = await openPage(post.json.data.attachments[0]!.url)
      expect(answer.status).toBe(302)
      expect(answer.headers.get('Location')).toMatch(/\/api\/storage\/attachments\//)
    })

    it('keeps only the link options it knows in the return path', async () => {
      const url = await teamBoardFile()
      const answer = await openPage(`${url}?download=1&proxy=1&next=https://evil.example`)
      expect(answer.headers.get('Location')).toBe(
        `/?auth=signin&callbackUrl=${encodeURIComponent(`${url}?download=1&proxy=1`)}`
      )
    })

    it('never builds a return path that leaves this origin', async () => {
      for (const [owner, file] of [
        ['..%2f..%2fadmin', createId('file')],
        ['%2F%2Fevil.example', createId('file')],
        [createId('post'), '..%2f..%2fadmin'],
      ] as const) {
        const request = new Request(`${ORIGIN}/api/files/post/${owner}/${file}`, {
          headers: { Accept: 'text/html' },
        })
        reader.headers = request.headers
        const answer = await handlers(PostFileRoute).GET!({
          request,
          params: { postId: decodeURIComponent(owner), fileId: decodeURIComponent(file) },
        })
        // An id that is not one cannot be a file: the plain 404.
        expect(answer.status).toBe(404)
        expect(answer.headers.get('Location')).toBeNull()
      }
    })
  }
)

/** A day-0 link exists only to prove the signer under test is the real one. */
describe('the link signer in this suite', () => {
  it('is the real one', () => {
    expect(getPublicUrlOrNull('attachments/x.txt')).toMatch(/\?read=[0-9a-f]{32}&exp=\d+$/)
  })
})
