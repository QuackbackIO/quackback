/**
 * The widget's feedback on a private portal. Every read (posts, a post,
 * boards, search, translations, the visitor's votes) and every write (a post,
 * a vote, a comment, a reaction) asks one gate: the portal lets the caller in,
 * or the caller is a widget visitor identified with a verified signed token.
 * Anonymous visitors and unverified widget sessions get the portal's empty
 * answers and a refusal as a value, and nothing is written. Each call carries
 * a real widget Bearer session, and the gate reads it from the database
 * exactly as a request would.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type BoardId,
  type PostCommentId,
  type PostId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  boards,
  eq,
  postCommentReactions,
  postComments,
  postVotes,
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

const {
  widgetListPublicPostsFn,
  widgetFetchPublicPostDetailFn,
  widgetFetchBoardCapabilitiesFn,
  widgetGetVotedPostsFn,
  widgetCreatePublicPostFn,
  widgetToggleVoteFn,
  widgetGetPostAttachmentLinksFn,
} = await import('../posts')
const { widgetCreateCommentFn, widgetAddReactionFn, widgetRemoveReactionFn } =
  await import('../comments')
const { widgetRequestPostTranslationsFn, widgetRequestPostBodyTranslationFn } =
  await import('../../post-translations')
const { handleWidgetSearch } = await import('@/routes/api/widget/search')

const fixture = await createDbTestFixture()
let board: BoardId
let post: PostId
let comment: PostCommentId
let visitorPrincipal: string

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
  allowedDomains?: string[]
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

/**
 * A widget session, sent as the widget sends it: a Bearer token.
 * - anonymous: a visitor the host never identified.
 * - verified: identified with a verified signed token.
 * - unverified: identified, but the identify was not verified.
 * - unmarked: a signed-in widget session with no identify record at all.
 */
type Visitor = 'anonymous' | 'verified' | 'unverified' | 'unmarked'

async function widgetVisitor(kind: Visitor, scope: 'widget' | 'portal' = 'widget') {
  const userId = createId('user') as UserId
  await testDb.insert(user).values({
    id: userId,
    name: 'Acme visitor',
    email: `visitor+${userId}@example.com`,
    emailVerified: kind !== 'anonymous',
    isAnonymous: kind === 'anonymous',
  })
  visitorPrincipal = createId('principal')
  await testDb.insert(principal).values({
    id: visitorPrincipal as never,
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
    scope,
    expiresAt: new Date(Date.now() + 3_600_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  if (kind === 'verified' || kind === 'unverified') {
    await testDb
      .insert(widgetIdentifiedSession)
      .values({ sessionId, hmacVerified: kind === 'verified' })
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

const REFUSAL = { ok: false, code: 'PORTAL_ACCESS_REQUIRED', message: expect.any(String) }

/** The visitor's rows each write would leave behind. */
async function visitorRows() {
  const by = visitorPrincipal as never
  const [created, votes, comments, reactions] = await Promise.all([
    testDb.select({ id: posts.id }).from(posts).where(eq(posts.principalId, by)),
    testDb.select({ id: postVotes.id }).from(postVotes).where(eq(postVotes.principalId, by)),
    testDb
      .select({ id: postComments.id })
      .from(postComments)
      .where(eq(postComments.principalId, by)),
    testDb
      .select({ id: postCommentReactions.id })
      .from(postCommentReactions)
      .where(
        and(eq(postCommentReactions.principalId, by), eq(postCommentReactions.emoji, '\u{1F44D}'))
      ),
  ])
  return created.length + votes.length + comments.length + reactions.length
}

interface Read {
  name: string
  /** What a refused caller gets: the portal's empty answer. */
  refused: () => Promise<void>
  /** What a caller the gate lets in gets. */
  served: () => Promise<void>
}

const READS: Read[] = [
  {
    name: 'post list',
    refused: async () => {
      const page = await widgetListPublicPostsFn({ data: { sort: 'new' } as never })
      expect(page).toEqual({ items: [], hasMore: false, total: 0 })
    },
    served: async () => {
      const page = (await widgetListPublicPostsFn({ data: { sort: 'new' } as never })) as {
        items: { id: string }[]
      }
      expect(page.items.map((p) => p.id)).toContain(post)
    },
  },
  {
    name: 'post detail',
    refused: async () => {
      expect(await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })).toBeNull()
    },
    served: async () => {
      expect(
        await widgetFetchPublicPostDetailFn({ data: { postId: post } as never })
      ).toMatchObject({ id: post })
    },
  },
  {
    name: 'board list',
    refused: async () => {
      expect(await widgetFetchBoardCapabilitiesFn()).toEqual({ permissions: {}, boards: [] })
    },
    served: async () => {
      const { boards: visible } = (await widgetFetchBoardCapabilitiesFn()) as {
        boards: { id: string }[]
      }
      expect(visible.map((b) => b.id)).toContain(board)
    },
  },
  {
    name: 'post search',
    refused: async () => expect(await search('zebracorn')).toEqual([]),
    served: async () => expect(await search('zebracorn')).toContain(post),
  },
  {
    name: 'post title translations',
    refused: async () => {
      expect(
        await widgetRequestPostTranslationsFn({ data: { postIds: [post], locale: 'fr' } })
      ).toEqual({ locale: null, results: [] })
    },
    served: async () => {
      const res = await widgetRequestPostTranslationsFn({ data: { postIds: [post], locale: 'fr' } })
      expect(res.locale).toBe('fr')
    },
  },
  {
    name: 'post body translation',
    refused: async () => {
      expect(
        await widgetRequestPostBodyTranslationFn({ data: { postId: post, locale: 'fr' } })
      ).toEqual({ locale: null, results: [] })
    },
    served: async () => {
      const res = await widgetRequestPostBodyTranslationFn({ data: { postId: post, locale: 'fr' } })
      expect(res.locale).toBe('fr')
    },
  },
  {
    name: "the visitor's votes",
    refused: async () => {
      await testDb
        .insert(postVotes)
        .values({ postId: post, principalId: visitorPrincipal as never })
      expect(await widgetGetVotedPostsFn()).toEqual({ votedPostIds: [] })
    },
    served: async () => {
      await testDb
        .insert(postVotes)
        .values({ postId: post, principalId: visitorPrincipal as never })
      expect(await widgetGetVotedPostsFn()).toEqual({ votedPostIds: [post] })
    },
  },
  {
    name: "a post's files",
    refused: async () => {
      expect(await widgetGetPostAttachmentLinksFn({ data: { postId: post } })).toEqual({
        ok: false,
        code: 'NOT_FOUND',
      })
    },
    served: async () => {
      expect(await widgetGetPostAttachmentLinksFn({ data: { postId: post } })).toEqual({
        ok: true,
        attachments: [],
      })
    },
  },
]

interface Write {
  name: string
  run: () => Promise<unknown>
  /** What a caller the gate lets in gets back. */
  served: (result: unknown) => void
}

const WRITES: Write[] = [
  {
    name: 'create post',
    run: () =>
      widgetCreatePublicPostFn({
        data: { boardId: board, title: 'Acme visitor idea', content: 'Please.' } as never,
      }),
    served: (result) => expect(result).toMatchObject({ id: expect.any(String) }),
  },
  {
    name: 'vote',
    run: () => widgetToggleVoteFn({ data: { postId: post } }),
    served: (result) => expect(result).toMatchObject({ voted: true }),
  },
  {
    name: 'comment',
    run: () => widgetCreateCommentFn({ data: { postId: post, content: 'Me too.' } as never }),
    served: (result) => expect(result).toMatchObject({ comment: { id: expect.any(String) } }),
  },
  {
    name: 'add reaction',
    run: () => widgetAddReactionFn({ data: { commentId: comment, emoji: '\u{1F44D}' } }),
    served: (result) => expect(result).toMatchObject({ added: true }),
  },
  {
    name: 'remove reaction',
    run: () => widgetRemoveReactionFn({ data: { commentId: comment, emoji: '\u{1F44D}' } }),
    served: (result) => expect(result).toMatchObject({ reactions: expect.any(Array) }),
  },
]

const REFUSED: Array<{ visitor: Visitor; widgetSignIn: boolean }> = [
  { visitor: 'anonymous', widgetSignIn: false },
  { visitor: 'anonymous', widgetSignIn: true },
  { visitor: 'unverified', widgetSignIn: false },
  { visitor: 'unverified', widgetSignIn: true },
  { visitor: 'unmarked', widgetSignIn: false },
]

describe('widget feedback on a private portal', () => {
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
    comment = createId('post_comment')
    await testDb
      .insert(postComments)
      .values({ id: comment, postId: post, principalId: author, content: 'Yes please.' })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe.each(REFUSED)(
    'refuses a $visitor widget visitor (widget sign-in $widgetSignIn)',
    ({ visitor, widgetSignIn }) => {
      beforeEach(async () => {
        await setPortalAccess({ visibility: 'private', widgetSignIn })
        await widgetVisitor(visitor)
      })

      it.each(READS)('$name: the empty answer', async ({ refused }) => {
        await refused()
      })

      it.each(WRITES)('$name: refused as a value, nothing written', async ({ run }) => {
        expect(await run()).toEqual(REFUSAL)
        expect(await visitorRows()).toBe(0)
      })
    }
  )

  describe.each([false, true])(
    'lets in a visitor identified with a verified token (widget sign-in %s)',
    (widgetSignIn) => {
      beforeEach(async () => {
        await setPortalAccess({ visibility: 'private', widgetSignIn })
        await widgetVisitor('verified')
      })

      it.each(READS)('$name: served', async ({ served }) => {
        await served()
      })

      it.each(WRITES)('$name: written', async ({ name, run, served }) => {
        if (name === 'remove reaction') {
          await widgetAddReactionFn({ data: { commentId: comment, emoji: '\u{1F44D}' } })
        }
        served(await run())
      })
    }
  )

  describe('a verified widget user on a session identify reused from the portal', () => {
    beforeEach(async () => {
      await setPortalAccess({ visibility: 'private', widgetSignIn: false })
      await widgetVisitor('verified', 'portal')
    })

    it.each(READS)('$name: served', async ({ served }) => {
      await served()
    })

    it.each(WRITES)('$name: written', async ({ name, run, served }) => {
      if (name === 'remove reaction') {
        await widgetAddReactionFn({ data: { commentId: comment, emoji: '\u{1F44D}' } })
      }
      served(await run())
    })
  })

  describe('a portal limited to listed email domains', () => {
    it('still refuses a verified widget visitor outside them', async () => {
      await setPortalAccess({ visibility: 'private', allowedDomains: ['acme.test'] })
      await widgetVisitor('verified')

      await READS[0].refused()
      expect(await WRITES[0].run()).toEqual(REFUSAL)
      expect(await visitorRows()).toBe(0)
    })
  })

  describe('a public portal', () => {
    beforeEach(async () => {
      await setPortalAccess({ visibility: 'public' })
      await widgetVisitor('anonymous')
    })

    it.each(READS)('$name: served to an anonymous visitor', async ({ served }) => {
      await served()
    })

    it.each(WRITES)('$name: written by an anonymous visitor', async ({ name, run, served }) => {
      if (name === 'remove reaction') {
        await widgetAddReactionFn({ data: { commentId: comment, emoji: '\u{1F44D}' } })
      }
      served(await run())
    })
  })
})
