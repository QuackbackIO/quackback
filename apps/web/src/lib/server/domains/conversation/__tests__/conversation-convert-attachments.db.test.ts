/**
 * Turning a conversation into a post carries the files the agent ticks, one by
 * one: each is copied into a new row the post owns, and the message keeps its
 * own. Only files on messages the customer can see may go; a file on an
 * internal note, another conversation or nowhere is refused, and nothing is
 * copied.
 *
 * Real Postgres (rolled back per test), the real conversion, createPost,
 * attach path, retention sweep, stable link and storage route. The object
 * store is an in-memory map; outbound fan-out is stubbed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type ConversationId,
  type FileId,
  type PostId,
  type PrincipalId,
  type TicketId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  conversationMessages,
  conversations,
  eq,
  files,
  posts,
  postStatuses,
  principal,
  tickets,
  ticketStatuses,
  user,
  type ConversationAttachment,
} from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { Actor } from '@/lib/server/policy/types'
import type { PostCreatedInput } from '@/lib/server/events/dispatch'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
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
vi.mock('@/lib/server/realtime/conversation-channels', async () =>
  (await import('@/lib/server/__tests__/conversation-visibility-mocks')).channelMocks()
)
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('@/lib/server/domains/channels', () => ({
  requireChannelAdapter: () => ({
    deliverLifecycleEvent: vi.fn(async () => {}),
    deliverMessage: vi.fn(async () => {}),
  }),
}))
vi.mock('@/lib/server/events/process', () => ({ processEvent: async () => undefined }))
const announced = vi.hoisted(() => [] as unknown[])
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/dispatch')>()),
  dispatchPostCreated: vi.fn(async (_actor: unknown, post: unknown) => {
    announced.push(post)
  }),
}))
vi.mock('@/lib/server/jobs/job-queue', () => ({
  enqueueJob: vi.fn(async () => ({ inserted: true, jobId: 'job_x' })),
}))
vi.mock('@/lib/server/domains/posts/post.autotag', () => ({ autoTagPost: async () => undefined }))
vi.mock('@/lib/server/content/rehost-images', () => ({
  rehostExternalImages: async (json: unknown) => json,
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
  }
})

/** The stable link's reader: a teammate's session. */
const reader = vi.hoisted(() => ({ actor: null as unknown, headers: new Headers() }))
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
    hasAuthCredentials: () => reader.actor !== null,
    getOptionalAuth: async () => (reader.actor ? { marker: 'session' } : null),
    policyActorFromAuth: async (auth: { marker?: string } | null) =>
      auth?.marker === 'session' ? reader.actor : actual.policyActorFromAuth(auth as never),
  }
})
vi.mock('@/lib/server/functions/portal-access', () => ({
  resolvePortalAccessForRequest: async () => ({ granted: true }),
}))

const { createPostFromConversation, postableConversationFiles } =
  await import('../conversation.convert')
const { sweepFileRetention } = await import('@/lib/server/domains/files/files.retention')
const { resignStoredAssetUrl } = await import('@/lib/server/storage/s3')
const { handleStorageGet } = await import('@/routes/api/storage/$')
const { Route: PostFileRoute } = await import('@/routes/api/files/post.$postId.$fileId')

type Handler = (args: { request: Request; params: Record<string, string> }) => Promise<Response>
const postFileGet = (
  PostFileRoute as unknown as {
    options: { server: { handlers: Record<string, Handler> } }
  }
).options.server.handlers.GET!

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: files.id, postId: files.postId }).from(files).limit(0)
  },
})

const DAY = 86_400_000
const ORIGIN = 'https://example.com'

let agent: PrincipalId
let visitor: PrincipalId
let boardId: BoardId
let actor: Actor
let conversationId: ConversationId

async function seedConversation(): Promise<ConversationId> {
  const [row] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor,
      channel: 'messenger',
      status: 'open',
      customAttributes: {},
    })
    .returning()
  return row!.id
}

/** A ticket on the customer; its own messages are team notes. */
async function seedTicket(): Promise<TicketId> {
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: createId('ticket_status') })
    .returning()
  const [ticket] = await testDb
    .insert(tickets)
    .values({ title: 'Linked', statusId: status!.id, requesterPrincipalId: visitor })
    .returning()
  return ticket!.id
}

/**
 * A message carrying one file the customer sent, the way the messenger stores
 * it: a `files/` object, a row the message owns, and a snapshot naming it.
 */
async function seedMessageFile(
  name: string,
  body: string,
  opts: {
    conversation?: ConversationId
    ticket?: TicketId
    isInternal?: boolean
    deleted?: boolean
    /** A team-only system notice (an assignment), public in the column but not to the customer. */
    teamNotice?: boolean
    /** The agent's own upload, named by the message but never attached. */
    staged?: boolean
  } = {}
): Promise<{ fileId: FileId; storageKey: string; url: string; messageId: string }> {
  const fileId = createId('file') as FileId
  const storageKey = `files/2026/12/${fileId}-${name}`
  bucket.set(storageKey, { bytes: new TextEncoder().encode(body), contentType: 'text/plain' })
  const url = `/api/storage/${storageKey}`
  const snapshot: ConversationAttachment = {
    url,
    name,
    contentType: 'text/plain',
    size: body.length,
    fileId,
    family: 'text',
  }
  const [message] = await testDb
    .insert(conversationMessages)
    .values({
      ...(opts.ticket
        ? { ticketId: opts.ticket }
        : { conversationId: opts.conversation ?? conversationId }),
      principalId: opts.isInternal || opts.staged ? agent : opts.teamNotice ? null : visitor,
      senderType: opts.teamNotice ? 'system' : opts.isInternal || opts.staged ? 'agent' : 'visitor',
      content: 'See attached',
      isInternal: opts.isInternal ?? !!opts.ticket,
      ...(opts.teamNotice ? { metadata: { systemEvent: { kind: 'assigned' } } as never } : {}),
      attachments: [snapshot],
      ...(opts.deleted ? { deletedAt: new Date() } : {}),
    })
    .returning()
  await testDb.insert(files).values({
    id: fileId,
    storageKey,
    name,
    contentType: 'text/plain',
    declaredType: 'text/plain',
    family: 'text',
    size: body.length,
    sha256: '0'.repeat(64),
    source: 'widget',
    uploadedById: opts.isInternal || opts.staged ? agent : visitor,
    messageId: opts.staged ? null : message!.id,
    attachedAt: opts.staged ? null : new Date(),
  })
  return { fileId, storageKey, url, messageId: message!.id }
}

/** A public message in this conversation whose snapshot names a file it does not hold. */
async function seedSnapshotNaming(fileId: FileId) {
  await testDb.insert(conversationMessages).values({
    conversationId,
    principalId: visitor,
    senderType: 'visitor',
    content: 'Look at this',
    attachments: [
      {
        url: '/api/storage/files/2026/12/other.txt',
        name: 'other.txt',
        contentType: 'text/plain',
        size: 1,
        fileId,
        family: 'text',
      },
    ],
  })
}

function convert(fileIds?: string[], title = 'Export fails') {
  return createPostFromConversation(
    { conversationId, boardId, title, content: 'From chat', fileIds },
    {
      agentActor: actor,
      agentPrincipalId: agent,
      agent: { principalId: agent, displayName: 'Ann' },
    }
  )
}

async function fileRow(id: string) {
  const [row] = await testDb
    .select()
    .from(files)
    .where(eq(files.id, id as FileId))
  return row
}

function openStable(url: string) {
  const { pathname } = new URL(url, ORIGIN)
  const [, , , , postId, fileId] = pathname.split('/')
  const request = new Request(new URL(url, ORIGIN))
  reader.headers = request.headers
  return postFileGet({ request, params: { postId: postId!, fileId: fileId! } })
}

const storageGet = (location: string) =>
  handleStorageGet({ request: new Request(new URL(location, ORIGIN)) })

const ownedCopies = () => [...bucket.keys()].filter((k) => k.startsWith('attachments/'))

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  bucket.clear()
  copies.length = 0
  announced.length = 0
  afterNextCopy = null
  agent = createId('principal')
  visitor = createId('principal')
  boardId = createId('board')
  const agentUser = createId('user') as UserId
  await testDb.insert(user).values({ id: agentUser, name: 'Ann', email: `${agentUser}@acme.test` })
  await testDb.insert(principal).values([
    { id: agent, userId: agentUser, type: 'user', role: 'admin', createdAt: new Date() },
    { id: visitor, type: 'anonymous', role: 'user', createdAt: new Date() },
  ])
  actor = { principalId: agent, principalType: 'user', role: 'admin', segmentIds: new Set() }
  reader.actor = actor
  reader.headers = new Headers()
  await testDb
    .insert(boards)
    .values({ id: boardId, name: 'Feedback', slug: String(boardId), access: DEFAULT_BOARD_ACCESS })
  await testDb
    .insert(postStatuses)
    .values({ name: 'Open', slug: `open-${boardId}`, isDefault: true })
  conversationId = await seedConversation()
})
afterEach(async () => {
  vi.useRealTimers()
  await fixture.rollback()
})
afterAll(() => fixture.close())

describe('files carried from a conversation to a post', () => {
  it('copies a ticked file to the post and leaves the message its own', async () => {
    const ticked = await seedMessageFile('diagnostics.txt', 'cpu: fine')
    const unticked = await seedMessageFile('other.txt', 'not this one')
    const messageRowBefore = await fileRow(ticked.fileId)

    const result = await convert([ticked.fileId])
    expect(result.created).toBe(true)

    const [post] = await testDb.select().from(posts).where(eq(posts.id, result.postId))
    expect(post!.attachments).toHaveLength(1)
    const copy = post!.attachments![0]!
    expect(copy.name).toBe('diagnostics.txt')
    // A copy under a new id; the message's row is untouched.
    expect(copy.fileId).not.toBe(ticked.fileId)
    const copyRow = await fileRow(copy.fileId!)
    expect(copyRow).toMatchObject({ postId: result.postId, messageId: null })
    expect(copyRow!.storageKey.startsWith('attachments/')).toBe(true)
    expect(await fileRow(ticked.fileId)).toEqual(messageRowBefore)
    // The unticked file went nowhere.
    expect(copies.map((c) => c.from)).toEqual([ticked.storageKey])
    expect(copies.some((c) => c.from === unticked.storageKey)).toBe(false)

    // post.created names the copy by its stable link.
    const stable = `/api/files/post/${result.postId}/${copy.fileId}`
    expect(announced).toHaveLength(1)
    expect((announced[0] as PostCreatedInput).attachments).toEqual([
      expect.objectContaining({ fileId: copy.fileId, name: 'diagnostics.txt', url: stable }),
    ])

    // Kept by the sweep two days on, and still served through the stable link.
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start + 2 * DAY)
    await sweepFileRetention({ now: new Date() })
    expect((await fileRow(copy.fileId!))?.deletedAt).toBeNull()
    const redirect = await openStable(stable)
    expect(redirect.status).toBe(302)
    const served = await storageGet(`${redirect.headers.get('Location')!}&proxy=1`)
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('cpu: fine')

    // The message serves its own object, as before.
    const messageLink = resignStoredAssetUrl(ticked.url)
    const fromMessage = await storageGet(`${messageLink}&proxy=1`)
    expect(fromMessage.status).toBe(200)
    expect(await fromMessage.text()).toBe('cpu: fine')
  })

  it('copies nothing when no file is ticked', async () => {
    await seedMessageFile('diagnostics.txt', 'cpu: fine')
    const result = await convert()
    const [post] = await testDb.select().from(posts).where(eq(posts.id, result.postId))
    expect(post!.attachments).toBeNull()
    expect(copies).toEqual([])
  })

  it('offers only files on live messages the customer can see', async () => {
    const shown = await seedMessageFile('shown.txt', 'a')
    await seedMessageFile('note.txt', 'b', { isInternal: true })
    await seedMessageFile('gone.txt', 'c', { deleted: true })
    await seedMessageFile('ticket-note.txt', 'd', { ticket: await seedTicket() })
    const elsewhere = await seedConversation()
    await seedMessageFile('elsewhere.txt', 'e', { conversation: elsewhere })
    await seedMessageFile('notice.txt', 'f', { teamNotice: true })
    await seedMessageFile('staged.txt', 'g', { staged: true })

    expect(await postableConversationFiles(conversationId, actor)).toEqual([
      {
        fileId: shown.fileId,
        name: 'shown.txt',
        contentType: 'text/plain',
        size: 1,
        family: 'text',
      },
    ])
  })

  it('refuses a file from an internal note, a team notice, another conversation, a deleted message or never attached, and copies nothing', async () => {
    await seedMessageFile('shown.txt', 'a')
    const note = await seedMessageFile('note.txt', 'b', { isInternal: true })
    const gone = await seedMessageFile('gone.txt', 'c', { deleted: true })
    const elsewhere = await seedConversation()
    const other = await seedMessageFile('elsewhere.txt', 'e', { conversation: elsewhere })
    const ticketNote = await seedMessageFile('ticket-note.txt', 'd', { ticket: await seedTicket() })
    const notice = await seedMessageFile('notice.txt', 'f', { teamNotice: true })
    const staged = await seedMessageFile('staged.txt', 'g', { staged: true })
    const stagedBefore = await fileRow(staged.fileId)

    for (const fileId of [
      note.fileId,
      other.fileId,
      gone.fileId,
      ticketNote.fileId,
      notice.fileId,
      staged.fileId,
    ]) {
      await expect(convert([fileId], `Leak ${fileId}`)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Invalid attachment',
      })
    }
    // An id that names no file at all gets the same answer.
    await expect(convert([createId('file')], 'Unknown')).rejects.toMatchObject({
      message: 'Invalid attachment',
    })
    expect(copies).toEqual([])
    const leaked = await testDb.select().from(posts).where(eq(posts.boardId, boardId))
    expect(leaked).toEqual([])
    // The staged file was neither moved nor taken.
    expect(await fileRow(staged.fileId)).toEqual(stagedBefore)
  })

  it("neither offers nor takes a file a public message names but another conversation's note holds", async () => {
    const elsewhere = await seedConversation()
    const foreign = await seedMessageFile('secret.txt', 's', {
      conversation: elsewhere,
      isInternal: true,
    })
    await seedSnapshotNaming(foreign.fileId)

    expect(await postableConversationFiles(conversationId, actor)).toEqual([])
    await expect(convert([foreign.fileId])).rejects.toMatchObject({
      message: 'Invalid attachment',
    })
    expect(copies).toEqual([])
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
  })

  it('takes nothing when the message is deleted while the post is being made', async () => {
    const ticked = await seedMessageFile('diagnostics.txt', 'cpu: fine')
    // The checks passed and the copy is made; then a teammate deletes the message.
    afterNextCopy = async () => {
      await testDb
        .update(conversationMessages)
        .set({ deletedAt: new Date() })
        .where(eq(conversationMessages.id, ticked.messageId as never))
    }
    await expect(convert([ticked.fileId])).rejects.toMatchObject({
      message: 'Invalid attachment',
    })
    expect(copies).toHaveLength(1)
    expect(ownedCopies()).toEqual([])
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
  })

  it('refuses more than ten files', async () => {
    const many = []
    for (let i = 0; i < 11; i++) many.push((await seedMessageFile(`f${i}.txt`, 'x')).fileId)
    await expect(convert(many)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Too many attachments (max 10)',
    })
    expect(copies).toEqual([])
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
  })

  it('discards the copy when the post fails after it was made', async () => {
    const ticked = await seedMessageFile('diagnostics.txt', 'cpu: fine')
    // The board goes between the copy and the post's write.
    afterNextCopy = async () => {
      await testDb.update(boards).set({ deletedAt: new Date() }).where(eq(boards.id, boardId))
    }
    await expect(convert([ticked.fileId])).rejects.toMatchObject({ code: 'BOARD_NOT_FOUND' })
    expect(copies).toHaveLength(1)
    expect(ownedCopies()).toEqual([])
    expect(bucket.has(ticked.storageKey)).toBe(true)
    expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toEqual([])
    // Only the message's row remains.
    expect(
      (await testDb.select().from(files)).filter((f) => f.storageKey.startsWith('attachments/'))
    ).toEqual([])
  })

  it('never puts files on an existing post when upvoting', async () => {
    const ticked = await seedMessageFile('diagnostics.txt', 'cpu: fine')
    const existing = createId('post') as PostId
    await testDb.insert(posts).values({
      id: existing,
      boardId,
      principalId: agent,
      title: 'Exists',
      content: '',
      voteCount: 1,
    })
    await createPostFromConversation(
      { conversationId, boardId, asUpvoteOfPostId: existing, fileIds: [ticked.fileId] },
      { agentActor: actor, agentPrincipalId: agent, agent: { principalId: agent } }
    )
    expect(copies).toEqual([])
    const [post] = await testDb.select().from(posts).where(eq(posts.id, existing))
    expect(post!.attachments).toBeNull()
  })

  it('refuses someone who may not act as an agent, before reading any file', async () => {
    const ticked = await seedMessageFile('diagnostics.txt', 'cpu: fine')
    const stranger: Actor = {
      principalId: visitor,
      principalType: 'anonymous',
      role: 'user',
      segmentIds: new Set(),
    }
    await expect(postableConversationFiles(conversationId, stranger)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(
      createPostFromConversation(
        { conversationId, boardId, title: 'Leak', fileIds: [ticked.fileId] },
        { agentActor: stranger, agentPrincipalId: visitor, agent: { principalId: visitor } }
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(copies).toEqual([])
  })
})
