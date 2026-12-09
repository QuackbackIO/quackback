/**
 * The widget's feedback reads answer as the portal's own reads do: a private
 * portal serves its posts, boards, search hits and post translations only to
 * a caller it lets in. Each call carries a real widget Bearer session, and the
 * portal gate reads it from the database exactly as a request would.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  posts,
  postStatuses,
  principal,
  session,
  settings,
  user,
  widgetIdentifiedSession,
  type BoardAccess,
} from '@/lib/server/db'
import { DEFAULT_PORTAL_CONFIG } from '@/lib/server/domains/settings/settings.types'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://acme.test'
  process.env.SECRET_KEY = 'test-secret-key-for-widget-private-portal-0123456789'
})

const effects = vi.hoisted(() => ({ headers: new Headers() }))

// The application cache, kept in memory: its kv rows are shared by every test
// file on the database.
const cache = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheGet: async (key: string) => (cache.has(key) ? structuredClone(cache.get(key)) : null),
  cacheSet: async (key: string, value: unknown) => {
    cache.set(key, structuredClone(value))
  },
  cacheDel: async (...keys: string[]) => {
    for (const key of keys) cache.delete(key)
  },
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-start/server', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => effects.headers,
}))
// Server functions run their validator and handler in-process.
vi.mock('@tanstack/react-start', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start')>()),
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    let validate: ((v: unknown) => unknown) | null = null
    let handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data?: unknown }) =>
      handler!({ data: validate ? validate(args?.data) : args?.data })
    fn.validator = (v: ((v: unknown) => unknown) | { parse: (v: unknown) => unknown }) => {
      validate = typeof v === 'function' ? v : (input) => v.parse(input)
      return fn
    }
    fn.middleware = () => fn
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      handler = h
      return fn
    }
    return fn
  },
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  findSettingsCached: async () => testDb.query.settings.findFirst(),
}))

const { widgetListPublicPostsFn, widgetFetchPublicPostDetailFn, widgetFetchBoardCapabilitiesFn } =
  await import('../posts')
const { widgetRequestPostTranslationsFn, widgetRequestPostBodyTranslationFn } =
  await import('../../post-translations')
const { handleWidgetSearch } = await import('@/routes/api/widget/search')

const fixture = await createDbTestFixture()
let board: BoardId
let post: PostId

const OPEN_BOARD: BoardAccess = {
  view: 'anonymous',
  submit: 'anonymous',
  vote: 'anonymous',
  comment: 'anonymous',
  segments: { view: [], submit: [], vote: [], comment: [] },
  moderation: { anonPosts: 'inherit', signedPosts: 'inherit', comments: 'inherit' },
}

async function setPortalAccess(access: {
  visibility: 'public' | 'private'
  widgetSignIn?: boolean
}) {
  const config = JSON.stringify({
    ...DEFAULT_PORTAL_CONFIG,
    access: { allowedDomains: [], allowedSegmentIds: [], widgetSignIn: false, ...access },
  })
  const existing = await testDb.query.settings.findFirst()
  if (existing) {
    await testDb.update(settings).set({ portalConfig: config }).where(eq(settings.id, existing.id))
  } else {
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${board}`, createdAt: new Date(), portalConfig: config })
  }
  cache.clear()
}

/** A widget session, sent as the widget sends it: a Bearer token. */
async function widgetVisitor(kind: 'anonymous' | 'verified') {
  const userId = createId('user') as UserId
  await testDb.insert(user).values({
    id: userId,
    name: 'Acme visitor',
    email: `visitor+${userId}@example.com`,
    emailVerified: kind === 'verified',
    isAnonymous: kind === 'anonymous',
  })
  await testDb.insert(principal).values({
    id: createId('principal'),
    userId,
    role: 'user',
    type: kind === 'anonymous' ? 'anonymous' : 'user',
    createdAt: new Date(),
  })
  const sessionId = `session_${userId}`
  const token = `token-${userId}`
  await testDb.insert(session).values({
    id: sessionId,
    userId,
    token,
    scope: 'widget',
    expiresAt: new Date(Date.now() + 3_600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  if (kind === 'verified') {
    await testDb.insert(widgetIdentifiedSession).values({ sessionId, hmacVerified: true })
  }
  effects.headers = new Headers({ authorization: `Bearer ${token}` })
}

async function search(q: string) {
  const res = await handleWidgetSearch({
    request: new Request(`http://acme.test/api/widget/search?q=${encodeURIComponent(q)}`, {
      headers: effects.headers,
    }),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: { posts: { id: string }[] } }).data.posts.map((p) => p.id)
}

async function listed() {
  const page = (await widgetListPublicPostsFn({ data: { sort: 'new' } as never })) as {
    items: { id: string }[]
  }
  return page.items.map((p) => p.id)
}

describe('widget feedback reads on a private portal', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    cache.clear()
    await fixture.begin()
    effects.headers = new Headers()
    board = createId('board')
    await testDb.insert(boards).values({
      id: board,
      name: 'Acme ideas',
      slug: `ideas-${board}`,
      access: OPEN_BOARD,
    })
    await testDb
      .insert(postStatuses)
      .values({ name: 'Open', slug: 'open', isDefault: true })
      .onConflictDoNothing()
    const status = await testDb.query.postStatuses.findFirst({
      where: eq(postStatuses.isDefault, true),
    })
    const authorUser = createId('user') as UserId
    await testDb
      .insert(user)
      .values({ id: authorUser, name: 'Acme author', email: `author+${authorUser}@example.com` })
    const author = createId('principal')
    await testDb
      .insert(principal)
      .values({ id: author, userId: authorUser, role: 'user', type: 'user', createdAt: new Date() })
    post = createId('post')
    await testDb.insert(posts).values({
      id: post,
      boardId: board,
      principalId: author,
      title: `Acme zebracorn mode`,
      content: 'Please add a dark mode.',
      statusId: status!.id,
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('serves an anonymous widget visitor nothing, as the portal does', async () => {
    await setPortalAccess({ visibility: 'private' })
    await widgetVisitor('anonymous')

    expect(await listed()).toEqual([])
    expect(await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })).toBeNull()
    const capabilities = (await widgetFetchBoardCapabilitiesFn()) as {
      permissions: Record<string, unknown>
      boards: unknown[]
    }
    expect(capabilities).toEqual({ permissions: {}, boards: [] })
    expect(await search('zebracorn')).toEqual([])
    expect(
      await widgetRequestPostTranslationsFn({ data: { postIds: [post], locale: 'fr' } })
    ).toEqual({ locale: null, results: [] })
    expect(
      await widgetRequestPostBodyTranslationFn({ data: { postId: post, locale: 'fr' } })
    ).toEqual({ locale: null, results: [] })
  })

  it('serves a visitor identified with a verified token when widget sign-in lets them in', async () => {
    await setPortalAccess({ visibility: 'private', widgetSignIn: true })
    await widgetVisitor('verified')

    expect(await listed()).toContain(post)
    expect(await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })).toMatchObject({
      id: post,
    })
    const { boards: visible } = (await widgetFetchBoardCapabilitiesFn()) as {
      boards: { id: string }[]
    }
    expect(visible.map((b) => b.id)).toContain(board)
    expect(await search('zebracorn')).toContain(post)
    expect(
      (await widgetRequestPostTranslationsFn({ data: { postIds: [post], locale: 'fr' } })).locale
    ).toBe('fr')
  })

  it('turns away the same identified visitor when widget sign-in is off, as the portal does', async () => {
    await setPortalAccess({ visibility: 'private', widgetSignIn: false })
    await widgetVisitor('verified')

    expect(await listed()).toEqual([])
    expect(await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })).toBeNull()
  })

  it('leaves a public portal open to an anonymous widget visitor', async () => {
    await setPortalAccess({ visibility: 'public' })
    await widgetVisitor('anonymous')

    expect(await listed()).toContain(post)
    expect(await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })).toMatchObject({
      id: post,
    })
    expect(await search('zebracorn')).toContain(post)
    expect(
      (await widgetRequestPostTranslationsFn({ data: { postIds: [post], locale: 'fr' } })).locale
    ).toBe('fr')
  })
})
