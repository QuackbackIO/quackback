/**
 * A status change with a comment needs the same permission on every surface:
 * post.set_status, as the app's Change status dialog (changePostStatusFn)
 * asks. No comment permission is needed on top: the
 * comment is the note on the change, checked by the same comment rules
 * (board access, locked comments) on every surface.
 *
 * Five surfaces, one teammate on a custom role:
 * - the app: changePostStatusFn
 * - REST: PATCH /api/v1/posts/:postId, POST /api/v1/posts/bulk-status
 * - MCP: triage_post, set_posts_status
 *
 * With post.set_status and no comment permission, each surface moves the
 * status and posts the comment. PATCH also needs post.view_private, as it does
 * for any change, because it answers with the post. Without post.set_status,
 * each refuses and writes nothing.
 *
 * Real Postgres (rolled back per test), real API keys and permission
 * resolution, the real route handlers, MCP tools and domain. Only the app's
 * session is faked: requireAuth checks the permission it is asked for
 * against the teammate's real resolved permissions.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/server'
import {
  createId,
  type BoardId,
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
  permissions as permissionsTable,
  postComments,
  posts,
  postStatuses,
  principal,
  rolePermissions,
  roles,
  user,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { McpAuthContext } from '@/lib/server/mcp/types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
// A server function is its handler here, called with `{ data }`.
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      middleware: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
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
vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  config: { s3PublicUrl: undefined, baseUrl: 'https://example.com' },
  getBaseUrl: () => 'https://example.com',
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_PORTAL_CONFIG } = await import('@/lib/server/domains/settings/settings.types')
  return { ...actual, getPortalConfig: async () => DEFAULT_PORTAL_CONFIG }
})
// Events stop where they would enter the outbox: nothing here is about delivery.
vi.mock('@/lib/server/events/process', () => ({ processEvent: async () => undefined }))

/** The signed-in teammate the app's server functions see. */
const session = vi.hoisted(() => ({
  principalId: '',
  userId: '',
  permissions: new Set<string>(),
}))
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()
  return {
    ...actual,
    requireAuth: async (options?: { permission?: string }) => {
      if (options?.permission && !session.permissions.has(options.permission))
        throw new Error(`Access denied: Requires permission '${options.permission}'`)
      return {
        scope: 'dashboard',
        permissions: [...session.permissions],
        user: { id: session.userId, email: 'mate@acme.test', name: 'Mate', image: null },
        principal: { id: session.principalId, role: 'member', type: 'user' },
        settings: { id: 'workspace_01', slug: 'acme', name: 'Acme', logoKey: null },
      }
    },
  }
})

const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
const { updateMemberRole } = await import('@/lib/server/domains/principals/principal.service')
const { permissionsForPrincipal } = await import('@/lib/server/policy/permissions')
const { resolveAuthContext } = await import('@/lib/server/mcp/handler')
const { registerPostTools } = await import('@/lib/server/mcp/tools/posts')
const { changePostStatusFn } = await import('@/lib/server/functions/posts')
const { Route: PostRoute } = await import('../$postId')
const { Route: BulkRoute } = await import('../bulk-status')

type Handler = (args: { request: Request; params?: Record<string, string> }) => Promise<Response>
const handlers = (route: unknown) =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers
const PATCH = handlers(PostRoute).PATCH
const BULK = handlers(BulkRoute).POST

type ServerFn = (args: { data: unknown }) => Promise<unknown>

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: rolePermissions.roleId }).from(rolePermissions).limit(0)
  },
})

let token = ''
let postId: PostId
let open: PostStatusId
let done: PostStatusId

/** A teammate on a custom role holding exactly `granted`, signed in, with a feedback key. */
async function seedTeammate(granted: PermissionKey[]) {
  const seedUser = async (role: 'admin' | 'member') => {
    const userId = createId('user') as UserId
    const principalId = createId('principal') as PrincipalId
    await testDb.insert(user).values({ id: userId, name: 'Mate', email: `${userId}@acme.test` })
    await testDb
      .insert(principal)
      .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
    return { userId, principalId }
  }
  const mate = await seedUser('admin')
  const manager = await seedUser('admin')
  const { plainTextKey } = await createApiKey(
    { name: 'Triage bot', scopes: ['read:feedback', 'write:feedback'] },
    mate.principalId
  )
  const roleId = createId('role') as RoleId
  await testDb.insert(roles).values({ id: roleId, key: roleId, name: 'Narrow', isSystem: false })
  for (const key of granted) {
    const [row] = await testDb
      .select({ id: permissionsTable.id })
      .from(permissionsTable)
      .where(eq(permissionsTable.key, key))
      .limit(1)
    await testDb.insert(rolePermissions).values({ roleId, permissionId: row.id })
  }
  await updateMemberRole(mate.principalId, 'member', manager.principalId, null, undefined, {
    assignRoleId: roleId,
    granterPermissions: ALL_PERMISSIONS,
    granterRole: 'admin',
  })
  token = plainTextKey
  session.principalId = mate.principalId
  session.userId = mate.userId
  session.permissions = new Set(await permissionsForPrincipal(mate.principalId, 'member'))
  // The role holds what it was given and nothing of comments.
  expect([...session.permissions].sort()).toEqual([...granted].sort())
}

async function mcpTools(): Promise<
  Map<string, (args: Record<string, unknown>) => Promise<CallToolResult>>
> {
  const auth = await resolveAuthContext(
    new Request('https://example.com/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
  )
  if (auth instanceof Response) throw new Error(`Expected an auth context, got ${auth.status}`)
  const tools = new Map()
  registerPostTools(
    { registerTool: (name: string, _c: unknown, h: unknown) => void tools.set(name, h) } as never,
    auth as McpAuthContext
  )
  return tools
}

function restRequest(path: string, method: string, body: unknown) {
  return new Request(`https://example.com${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
}

const COMMENT = 'Shipped in 2.4'

/** Each surface changes `postId` to `done` with COMMENT; resolves when it says it did. */
const SURFACES: Record<string, () => Promise<void>> = {
  'app: Change status (changePostStatusFn)': async () => {
    await (changePostStatusFn as unknown as ServerFn)({
      data: { id: postId, statusId: done, comment: COMMENT },
    })
  },
  'REST: PATCH /posts/:postId': async () => {
    const res = await PATCH({
      request: restRequest(`/api/v1/posts/${postId}`, 'PATCH', {
        statusId: done,
        comment: COMMENT,
      }),
      params: { postId },
    })
    if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`)
  },
  'REST: POST /posts/bulk-status': async () => {
    const res = await BULK({
      request: restRequest('/api/v1/posts/bulk-status', 'POST', {
        postIds: [postId],
        statusId: done,
        comment: COMMENT,
      }),
    })
    if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`)
    const body = (await res.json()) as { data: { succeeded: string[]; failed: unknown[] } }
    if (body.data.succeeded.length !== 1) throw new Error(JSON.stringify(body.data.failed))
  },
  'MCP: triage_post': async () => {
    const result = await (await mcpTools()).get('triage_post')!({
      postId,
      statusId: done,
      comment: COMMENT,
    })
    if (result.isError) throw new Error(JSON.stringify(result.content))
  },
  'MCP: set_posts_status': async () => {
    const result = await (await mcpTools()).get('set_posts_status')!({
      postIds: [postId],
      statusId: done,
      comment: COMMENT,
    })
    const text = result.content.map((p) => ('text' in p ? p.text : '')).join('')
    if (result.isError || !text.includes(postId)) throw new Error(text)
    if ((JSON.parse(text) as { succeeded: string[] }).succeeded.length !== 1) throw new Error(text)
  },
}

async function statusOf(id: PostId) {
  const [row] = await testDb
    .select({ statusId: posts.statusId })
    .from(posts)
    .where(eq(posts.id, id))
  return row.statusId
}

async function commentsOn(id: PostId) {
  return testDb
    .select({ content: postComments.content })
    .from(postComments)
    .where(eq(postComments.postId, id))
}

beforeEach(async () => {
  await fixture.begin()
  const boardId = createId('board') as BoardId
  await testDb
    .insert(boards)
    .values({ id: boardId, name: 'Feedback', slug: String(boardId), access: DEFAULT_BOARD_ACCESS })
  open = createId('post_status') as PostStatusId
  done = createId('post_status') as PostStatusId
  await testDb.insert(postStatuses).values([
    { id: open, name: 'Open', slug: `open-${open}` },
    { id: done, name: 'Done', slug: `done-${done}`, category: 'complete' },
  ])
  const authorId = createId('principal') as PrincipalId
  await testDb
    .insert(principal)
    .values({ id: authorId, role: 'user', type: 'anonymous', createdAt: new Date() })
  postId = createId('post') as PostId
  await testDb.insert(posts).values({
    id: postId,
    boardId,
    title: 'An idea',
    content: '',
    statusId: open,
    principalId: authorId,
  })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

/**
 * What a surface needs beside post.set_status, whether or not a comment rides
 * on the change: PATCH answers with the post, so it also needs to read it.
 */
const ALSO_NEEDS: Record<string, PermissionKey[]> = {
  'REST: PATCH /posts/:postId': [PERMISSIONS.POST_VIEW_PRIVATE],
}

describe.skipIf(!fixture.available)('a status change with a comment, on every surface', () => {
  it('leaves the post intact if a read-only board refuses the status comment', async () => {
    await seedTeammate([
      PERMISSIONS.POST_SET_STATUS,
      PERMISSIONS.POST_VIEW_PRIVATE,
      PERMISSIONS.POST_EDIT,
    ])
    const before = await testDb.query.posts.findFirst({ where: eq(posts.id, postId) })
    await testDb.update(boards).set({ readOnly: true }).where(eq(boards.id, before!.boardId))

    const response = await PATCH({
      request: restRequest(`/api/v1/posts/${postId}`, 'PATCH', {
        title: 'Changed by a refused PATCH',
        statusId: done,
        comment: COMMENT,
      }),
      params: { postId },
    })

    expect(response.status).toBe(403)
    const after = await testDb.query.posts.findFirst({ where: eq(posts.id, postId) })
    expect(after).toMatchObject({ title: before!.title, statusId: before!.statusId })
    expect(await commentsOn(postId)).toHaveLength(0)
  })

  it('commits the edit together with an accepted status comment', async () => {
    await seedTeammate([
      PERMISSIONS.POST_SET_STATUS,
      PERMISSIONS.POST_VIEW_PRIVATE,
      PERMISSIONS.POST_EDIT,
    ])

    const response = await PATCH({
      request: restRequest(`/api/v1/posts/${postId}`, 'PATCH', {
        title: 'Edited',
        statusId: done,
        comment: COMMENT,
      }),
      params: { postId },
    })

    expect(response.status).toBe(200)
    const after = await testDb.query.posts.findFirst({ where: eq(posts.id, postId) })
    expect(after).toMatchObject({ title: 'Edited', statusId: done })
    expect(await commentsOn(postId)).toEqual([{ content: COMMENT }])
  })

  it('lists every surface it means to', () => {
    expect(Object.keys(SURFACES)).toHaveLength(5)
    for (const surface of Object.keys(ALSO_NEEDS)) expect(SURFACES).toHaveProperty([surface])
  })

  it.each(Object.keys(SURFACES))(
    '%s: post.set_status is enough, with no comment permission',
    async (surface) => {
      await seedTeammate([PERMISSIONS.POST_SET_STATUS, ...(ALSO_NEEDS[surface] ?? [])])
      await SURFACES[surface]()
      expect(await statusOf(postId)).toBe(done)
      expect(await commentsOn(postId)).toEqual([{ content: COMMENT }])
    }
  )

  it.each(Object.keys(SURFACES))(
    '%s: without post.set_status it is refused and writes nothing',
    async (surface) => {
      await seedTeammate(ALSO_NEEDS[surface] ?? [])
      await expect(SURFACES[surface]()).rejects.toThrow(/post\.set_status/)
      expect(await statusOf(postId)).toBe(open)
      expect(await commentsOn(postId)).toEqual([])
    }
  )
})
