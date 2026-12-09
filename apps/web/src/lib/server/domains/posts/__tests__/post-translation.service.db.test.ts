/**
 * Real-Postgres proof of feedback post translation: only posts the reader may
 * see are read, sent to the model or answered; a translation is made once per
 * post and language and kept until the post's words change; the post page's
 * call names the post's language; and new translations stop, while kept ones
 * still show, at the AI allowance and the daily limit.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const knobs = vi.hoisted(() => ({
  translatePosts: true,
  exhausted: false,
  dailyLimit: undefined as number | undefined,
  bucketCount: 1 as number | null,
}))
vi.mock('@/lib/server/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/config')>()
  return {
    ...original,
    config: new Proxy(original.config, {
      get(target, prop) {
        if (prop === 'openaiApiKey') return 'test-key'
        if (prop === 'openaiBaseUrl') return 'http://localhost:9999/v1'
        if (prop === 'postTranslationDailyLimit') return knobs.dailyLimit
        return Reflect.get(target, prop)
      },
    }),
  }
})
vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: () => true,
  structuredOutputProviderOptions: () => ({}),
}))
vi.mock('@/lib/server/domains/ai/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/models')>()),
  getChatModel: () => 'gpt-test',
}))
vi.mock('@/lib/server/domains/ai/ai-budget', () => ({
  getAiBudgetStatus: async () => ({
    cap: 1000,
    used: knobs.exhausted ? 1000 : 0,
    exhausted: knobs.exhausted,
    window: { kind: 'month', start: new Date(), end: new Date() },
  }),
}))
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'usage', settled: async () => {} }),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeatureLive: async () => true,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async () => ({ mainLanguage: 'en', translatePosts: knobs.translatePosts }),
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: async () => ({ count: knobs.bucketCount }),
}))
// Marks content that went through the read-time image re-signing.
vi.mock('@/lib/server/content/storage-read-urls', () => ({
  contentJsonForClient: <T extends { attrs?: object } | null>(node: T): T =>
    node ? { ...node, attrs: { ...node.attrs, readForClient: true } } : node,
}))
const mockChat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))
vi.mock('@tanstack/ai-openai/compatible', () => ({ openaiCompatibleText: () => ({}) }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, eq, posts, postTranslations, principal, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { translatePostBody, translatePostTitles } from '../post-translation.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: postTranslations.id }).from(postTranslations).limit(0)
  },
})

let author: PrincipalId
let board: BoardId
let teamBoard: BoardId

async function seedPost(values: Partial<typeof posts.$inferInsert> = {}): Promise<PostId> {
  const id = createId('post')
  await testDb.insert(posts).values({
    id,
    boardId: board,
    title: 'Dunkelmodus',
    content: 'Bitte einen Dunkelmodus.',
    principalId: author,
    ...values,
  })
  return id
}

const reader = { locale: 'fr', actor: ANONYMOUS_ACTOR, clientIp: '203.0.113.9' }
const titles = (postIds: PostId[], locale = 'fr') =>
  translatePostTitles({ ...reader, locale, postIds })
const body = (postId: PostId, locale = 'fr') => translatePostBody({ ...reader, locale, postId })

/** Every title the model was sent, over every call. */
function titlesSentToModel(): string {
  return mockChat.mock.calls
    .map((call) => JSON.stringify((call[0] as { messages: unknown }).messages))
    .join('\n')
}

function titleAnswer(ids: PostId[], title = 'Mode sombre') {
  return { titles: ids.map((id) => ({ id, sameLanguage: false, title })) }
}
const bodyAnswer = {
  sourceLanguage: 'de',
  sameLanguage: false,
  title: 'Mode sombre',
  body: 'Un mode sombre, s’il vous plaît.',
}

async function rowsFor(postId: PostId) {
  return testDb.select().from(postTranslations).where(eq(postTranslations.postId, postId))
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  mockChat.mockReset()
  Object.assign(knobs, {
    translatePosts: true,
    exhausted: false,
    dailyLimit: undefined,
    bucketCount: 1,
  })
  author = createId('principal')
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Author', email: `${author}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: author, userId, type: 'user', role: 'user', createdAt: new Date() })
  board = createId('board')
  teamBoard = createId('board')
  await testDb.insert(boards).values([
    { id: board, name: 'Ideas', slug: String(board), access: DEFAULT_BOARD_ACCESS },
    {
      id: teamBoard,
      name: 'Internal',
      slug: String(teamBoard),
      access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
    },
  ])
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('visibility', () => {
  it('never reads, sends or answers a post the reader may not see', async () => {
    const open = await seedPost({ title: 'Offener Beitrag' })
    const hidden = [
      await seedPost({ boardId: teamBoard, title: 'Geheimer Plan' }),
      await seedPost({ moderationState: 'pending', title: 'Wartet auf Freigabe' }),
      await seedPost({ deletedAt: new Date(), title: 'Gelöschter Beitrag' }),
      await seedPost({ canonicalPostId: open, mergedAt: new Date(), title: 'Zusammengeführt' }),
    ]
    mockChat.mockResolvedValue(titleAnswer([open, ...hidden]))

    const results = await titles([open, ...hidden])
    expect(results.map((r) => r.postId)).toEqual([open])
    for (const id of hidden) {
      expect(await body(id)).toBeNull()
      expect(await rowsFor(id)).toHaveLength(0)
    }
    const sent = titlesSentToModel()
    expect(sent).toContain('Offener Beitrag')
    for (const word of ['Geheimer Plan', 'Wartet auf Freigabe', 'Gelöschter', 'Zusammengeführt']) {
      expect(sent).not.toContain(word)
    }
  })

  it('does not hand a kept translation of a team-only post to an anonymous reader', async () => {
    const secret = await seedPost({ boardId: teamBoard })
    await testDb.insert(postTranslations).values({
      postId: secret,
      locale: 'fr',
      title: 'Plan secret',
      sourceHash: 'x',
    })
    expect(await titles([secret])).toEqual([])
    expect(await body(secret)).toBeNull()
  })
})

describe('titles', () => {
  it('translates once per post and language, then reads the kept row', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue(titleAnswer([id]))
    expect(await titles([id])).toEqual([
      {
        postId: id,
        status: 'translated',
        title: 'Mode sombre',
        contentJson: null,
        sourceLanguage: 'de',
      },
    ])
    expect(await titles([id])).toHaveLength(1)
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [row] = await rowsFor(id)
    expect(row).toMatchObject({ locale: 'fr', title: 'Mode sombre', content: null })
  })

  it('remembers a title already in the reader language and does not ask again', async () => {
    // Too short for the detector: the model decides.
    const id = await seedPost({ title: 'Mode sombre', content: '' })
    mockChat.mockResolvedValue({ titles: [{ id, sameLanguage: true, title: 'Mode sombre' }] })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(mockChat).toHaveBeenCalledTimes(1)
    // A list's model call never names the post's language.
    const [post] = await testDb.select().from(posts).where(eq(posts.id, id))
    expect(post.contentLanguage).toBeNull()
  })

  it('skips the model for a post known to be written in the reader language', async () => {
    const id = await seedPost({ contentLanguage: 'fr' })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('asks at most 30 titles per model call', async () => {
    const ids: PostId[] = []
    for (let i = 0; i < 35; i++) ids.push(await seedPost({ title: `Idee ${i}` }))
    mockChat.mockImplementation(async (opts: { messages: Array<{ content: string }> }) => ({
      titles: ids
        .filter((id) => opts.messages[0].content.includes(id))
        .map((id) => ({ id, sameLanguage: false, title: 'Idée' })),
    }))
    const results = await titles(ids)
    expect(mockChat).toHaveBeenCalledTimes(2)
    expect(results.filter((r) => r.status === 'translated')).toHaveLength(35)
  })

  it('sends a post to the model once while another list is already translating it', async () => {
    const [a, b, c] = [
      await seedPost({ title: 'Idee A' }),
      await seedPost({ title: 'Idee B' }),
      await seedPost({ title: 'Idee C' }),
    ]
    let release!: () => void
    mockChat.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(titleAnswer([a, b]))))
    )
    mockChat.mockImplementationOnce(async () => titleAnswer([c]))
    const first = titles([a, b])
    await vi.waitFor(() => expect(mockChat).toHaveBeenCalledTimes(1))
    // Another list, overlapping: b waits for the first call, only c is sent.
    const second = titles([b, c])
    await vi.waitFor(() => expect(mockChat).toHaveBeenCalledTimes(2))
    const sentSecond = JSON.stringify((mockChat.mock.calls[1][0] as { messages: unknown }).messages)
    expect(sentSecond).toContain(c)
    expect(sentSecond).not.toContain(b)
    release()
    const [one, two] = await Promise.all([first, second])
    expect(one.map((r) => [r.postId, r.status])).toEqual([
      [a, 'translated'],
      [b, 'translated'],
    ])
    expect(two.map((r) => [r.postId, r.status])).toEqual([
      [b, 'translated'],
      [c, 'translated'],
    ])
    expect(mockChat).toHaveBeenCalledTimes(2)
    for (const id of [a, b, c]) expect(await rowsFor(id)).toHaveLength(1)
  })

  it('does not replace a kept body translation with a title-only one', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValueOnce(bodyAnswer)
    await body(id)
    // The same words and language: the list reads the body row's title.
    expect(await titles([id])).toMatchObject([{ status: 'translated', title: 'Mode sombre' }])
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [row] = await rowsFor(id)
    expect(row.content).toContain('Un mode sombre')
  })
})

describe('language named on this server', () => {
  const english = [
    {
      title: 'Dark mode for the dashboard',
      content: 'It would be great to have a dark mode, my eyes hurt when I work at night.',
    },
    {
      title: 'Export posts to a spreadsheet',
      content: 'We need to export every post with its votes once a month for our reports.',
    },
    {
      title: 'Single sign-on with Okta',
      content: 'Please support signing in with Okta so the whole team can use one account.',
    },
  ]

  it("makes no model call for an English workspace's English readers, and keeps the language", async () => {
    const ids: PostId[] = []
    for (const post of english) ids.push(await seedPost(post))
    expect(await titles(ids, 'en')).toEqual(
      ids.map((postId) => ({ postId, status: 'same_language' }))
    )
    for (const id of ids)
      expect(await body(id, 'en')).toEqual({ postId: id, status: 'same_language' })
    expect(mockChat).not.toHaveBeenCalled()
    for (const id of ids) {
      const [post] = await testDb.select().from(posts).where(eq(posts.id, id))
      expect(post.contentLanguage).toBe('en')
      expect(await rowsFor(id)).toHaveLength(0)
    }
  })

  it('still asks the model for a reader of another language', async () => {
    const id = await seedPost(english[0])
    const german = await seedPost({
      title: 'Dunkelmodus für das Dashboard',
      content: 'Bitte einen Dunkelmodus, abends tun mir beim Arbeiten die Augen weh.',
    })
    mockChat.mockResolvedValue({
      titles: [{ id: german, sameLanguage: false, title: 'Dark mode for the dashboard' }],
    })
    expect(await titles([id, german], 'en')).toEqual([
      { postId: id, status: 'same_language' },
      {
        postId: german,
        status: 'translated',
        title: 'Dark mode for the dashboard',
        contentJson: null,
        sourceLanguage: 'de',
      },
    ])
    expect(mockChat).toHaveBeenCalledTimes(1)
    // Only the German post is sent.
    expect(titlesSentToModel()).toContain(german)
    expect(titlesSentToModel()).not.toContain(id)
  })

  it('asks the model when the post is too short to be sure of', async () => {
    const id = await seedPost({ title: 'Dark mode', content: '' })
    mockChat.mockResolvedValue({ titles: [{ id, sameLanguage: true, title: 'Dark mode' }] })
    expect(await titles([id], 'en')).toEqual([{ postId: id, status: 'same_language' }])
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [post] = await testDb.select().from(posts).where(eq(posts.id, id))
    expect(post.contentLanguage).toBeNull()
  })
})

describe('post page', () => {
  it('translates title and body once, names the post language, and keeps it', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue(bodyAnswer)
    const first = await body(id)
    expect(first).toMatchObject({
      status: 'translated',
      title: 'Mode sombre',
      sourceLanguage: 'de',
    })
    const second = await body(id)
    expect(second).toEqual(first)
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [post] = await testDb.select().from(posts).where(eq(posts.id, id))
    expect(post.contentLanguage).toBe('de')
    // A German reader of the German post needs no call.
    expect(await body(id, 'de')).toEqual({ postId: id, status: 'same_language' })
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('makes a stale translation again after the words change, and never serves the old one', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValueOnce(bodyAnswer)
    await body(id)
    await testDb
      .update(posts)
      .set({ title: 'Nachtmodus', contentLanguage: null })
      .where(eq(posts.id, id))
    mockChat.mockResolvedValueOnce({ ...bodyAnswer, title: 'Mode nuit' })
    expect(await body(id)).toMatchObject({ status: 'translated', title: 'Mode nuit' })
    expect(mockChat).toHaveBeenCalledTimes(2)
    expect(await rowsFor(id)).toHaveLength(1)
  })

  it('asks about the body even when a list judged the title to be in the reader language', async () => {
    const id = await seedPost({
      title: 'Mode sombre',
      content: 'Bitte einen Dunkelmodus für das ganze Dashboard.',
    })
    mockChat.mockResolvedValueOnce({ titles: [{ id, sameLanguage: true, title: 'Mode sombre' }] })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    mockChat.mockResolvedValueOnce(bodyAnswer)
    expect(await body(id)).toMatchObject({ status: 'translated', sourceLanguage: 'de' })
    expect(mockChat).toHaveBeenCalledTimes(2)
  })

  it('asks about the body when only a list judged it in this language, though another reader named its language', async () => {
    const id = await seedPost({ title: 'Mode sombre' })
    mockChat.mockResolvedValueOnce({
      ...bodyAnswer,
      title: 'Dark mode',
      body: 'A dark mode, please.',
    })
    expect(await body(id, 'en')).toMatchObject({ status: 'translated' })
    mockChat.mockResolvedValueOnce({ titles: [{ id, sameLanguage: true, title: 'Mode sombre' }] })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    mockChat.mockResolvedValueOnce(bodyAnswer)
    expect(await body(id)).toMatchObject({ status: 'translated', title: 'Mode sombre' })
    expect(mockChat).toHaveBeenCalledTimes(3)
  })

  it('keeps the post page verdict that a post is in the reader language, and does not ask again', async () => {
    const id = await seedPost({ title: 'Mode sombre', content: 'Un mode sombre, merci.' })
    mockChat.mockResolvedValue({
      sourceLanguage: 'fr',
      sameLanguage: true,
      title: 'Mode sombre',
      body: 'Un mode sombre, merci.',
    })
    expect(await body(id)).toEqual({ postId: id, status: 'same_language' })
    expect(await body(id)).toEqual({ postId: id, status: 'same_language' })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('re-signs image links in the body it sends, fresh or kept, and stores them as made', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue(bodyAnswer)
    const fresh = await body(id)
    const kept = await body(id)
    for (const result of [fresh, kept]) {
      expect(result).toMatchObject({ contentJson: { attrs: { readForClient: true } } })
    }
    const [row] = await rowsFor(id)
    expect(row.contentJson).not.toHaveProperty('attrs.readForClient')
  })

  it('makes one model call and one row for two requests at once', async () => {
    const id = await seedPost()
    let release!: () => void
    mockChat.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(bodyAnswer)))
    )
    const both = Promise.all([body(id), body(id)])
    await vi.waitFor(() => expect(mockChat).toHaveBeenCalledTimes(1))
    release()
    const [a, b] = await both
    expect(a).toEqual(b)
    expect(mockChat).toHaveBeenCalledTimes(1)
    expect(await rowsFor(id)).toHaveLength(1)
  })

  it('shows the original when the translation adds a link, and keeps nothing', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue({ ...bodyAnswer, body: 'Voir [ici](https://evil.example)' })
    expect(await body(id)).toEqual({ postId: id, status: 'unavailable', reason: 'failed' })
    expect(await rowsFor(id)).toHaveLength(0)
  })

  it('shows the original and keeps nothing when the answer calls a German post French', async () => {
    // Too short for the detector: only the model could name it.
    const id = await seedPost({ content: 'Bitte.' })
    mockChat.mockResolvedValue({ ...bodyAnswer, sameLanguage: true })
    expect(await body(id)).toEqual({ postId: id, status: 'unavailable', reason: 'failed' })
    expect(await rowsFor(id)).toHaveLength(0)
    const [post] = await testDb.select().from(posts).where(eq(posts.id, id))
    expect(post.contentLanguage).toBeNull()
  })

  it('does not translate a body over 8,000 characters', async () => {
    const id = await seedPost({ content: 'Wort '.repeat(1700) })
    expect(await body(id)).toEqual({ postId: id, status: 'unavailable', reason: 'too_long' })
    expect(mockChat).not.toHaveBeenCalled()
  })
})

describe('limits', () => {
  it('answers nothing with the setting off, even a kept translation', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue(bodyAnswer)
    await body(id)
    knobs.translatePosts = false
    expect(await titles([id])).toEqual([])
    expect(await body(id)).toBeNull()
  })

  it('stops new translations when the AI allowance is used up, and still shows kept ones', async () => {
    const kept = await seedPost()
    const fresh = await seedPost({ title: 'Neue Idee' })
    mockChat.mockResolvedValue(bodyAnswer)
    await body(kept)
    knobs.exhausted = true
    mockChat.mockClear()
    expect(await body(kept)).toMatchObject({ status: 'translated' })
    expect(await body(fresh)).toEqual({ postId: fresh, status: 'unavailable', reason: 'limit' })
    expect(await titles([kept, fresh])).toEqual([
      expect.objectContaining({ postId: kept, status: 'translated' }),
      { postId: fresh, status: 'unavailable', reason: 'limit' },
    ])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('stops new translations at the daily limit', async () => {
    knobs.dailyLimit = 1
    const first = await seedPost()
    const second = await seedPost({ title: 'Zweite Idee' })
    mockChat.mockResolvedValue(bodyAnswer)
    expect(await body(first)).toMatchObject({ status: 'translated' })
    expect(await body(second)).toEqual({ postId: second, status: 'unavailable', reason: 'limit' })
    expect(mockChat).toHaveBeenCalledTimes(1)
  })

  it('stops new translations for a client over its limit', async () => {
    knobs.bucketCount = 61
    const id = await seedPost()
    expect(await body(id)).toEqual({ postId: id, status: 'unavailable', reason: 'limit' })
    expect(mockChat).not.toHaveBeenCalled()
  })
})
