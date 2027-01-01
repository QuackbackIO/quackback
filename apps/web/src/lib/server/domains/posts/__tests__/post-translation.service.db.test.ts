/**
 * Real-Postgres proof of feedback post translation: only posts the reader may
 * see are read, sent to the model or answered; a translation is made once per
 * post and language and kept until the post's words change; the post page's
 * call names the post's language; a post whose language the worker named
 * costs its own readers no model call; and new translations stop, while kept
 * ones still show, at the AI allowance and the daily limit.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const knobs = vi.hoisted(() => ({
  translatePosts: true,
  extra: ['fr', 'de', 'zh-cn', 'zh-tw', 'pt-br'] as string[],
  glossary: { protectedTerms: [] as string[], fixedTranslations: [] },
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
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getTranslatedLanguages: async () => ({ defaultLanguage: 'en', extra: knobs.extra }),
  getTranslationGlossary: async () => knobs.glossary,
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
import { postSourceHash } from '../post-translation.prompt'
import { translatePostBody, translatePostTitles } from '../post-translation.service'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { runPostLanguageBackfill } from '../post-language.jobs'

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
    extra: ['fr', 'de', 'zh-cn', 'zh-tw', 'pt-br'] as string[],
    glossary: { protectedTerms: [] as string[], fixedTranslations: [] },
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

describe('the languages posts are translated into', () => {
  afterEach(() => {
    knobs.extra = ['fr', 'de', 'zh-cn', 'zh-tw', 'pt-br']
  })

  it.each(['sv', 'nl'])(
    'shows a reader of %s the original, with nothing offered',
    async (locale) => {
      const id = await seedPost()
      await testDb.insert(postTranslations).values({
        postId: id,
        locale,
        title: 'Kept from before',
        sameLanguage: false,
        sourceHash: postSourceHash({ title: 'Dunkelmodus', content: 'Bitte einen Dunkelmodus.' }),
      })
      expect(await titles([id], locale)).toEqual([])
      expect(await body(id, locale)).toBeNull()
      expect(mockChat).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['pt-br', 'pt-pt'],
    ['zh-cn', 'zh-tw'],
  ])('takes a variant of one: %s listed, read in %s', async (listed, locale) => {
    knobs.extra = [listed]
    const id = await seedPost()
    mockChat.mockResolvedValueOnce(titleAnswer([id]))
    expect(await titles([id], locale)).toMatchObject([{ status: 'translated' }])
  })

  it('takes the default language', async () => {
    knobs.extra = []
    const id = await seedPost()
    mockChat.mockResolvedValueOnce(titleAnswer([id]))
    expect(await titles([id], 'en')).toMatchObject([{ status: 'translated' }])
  })
})

describe('titles', () => {
  it('omits provider text from both list and post translation failures', async () => {
    const id = await seedPost()
    mockChat.mockRejectedValue(new Error('private-text'))
    expect(await titles([id])).toMatchObject([{ reason: 'failed' }])
    expect(await body(id)).toMatchObject({ reason: 'failed' })
    expect(lines.join()).toContain('post title translation failed')
    expect(lines.join()).toContain('post translation failed')
    expect(lines.join()).not.toContain('private-text')
  })

  it('translates once per post and language, then reads the kept row', async () => {
    const id = await seedPost()
    mockChat.mockResolvedValue(titleAnswer([id]))
    expect(await titles([id])).toEqual([
      {
        postId: id,
        status: 'translated',
        title: 'Mode sombre',
        contentJson: null,
        sourceLanguage: null,
      },
    ])
    expect(await titles([id])).toHaveLength(1)
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [row] = await rowsFor(id)
    expect(row).toMatchObject({ locale: 'fr', title: 'Mode sombre', content: null })
  })

  it('remembers a title already in the reader language and does not ask again', async () => {
    const id = await seedPost({ title: 'Mode sombre' })
    mockChat.mockResolvedValue({ titles: [{ id, sameLanguage: true, title: 'Mode sombre' }] })
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(await titles([id])).toEqual([{ postId: id, status: 'same_language' }])
    expect(mockChat).toHaveBeenCalledTimes(1)
    // A list call never names the post's language.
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
    const id = await seedPost()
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

describe('a language named on the worker', () => {
  const english = {
    title: 'Dark mode for the dashboard',
    content: 'It would be great to have a dark mode, my eyes hurt when I work at night.',
  }

  it('costs readers of that language no model call, on the list or the post page', async () => {
    const ids = [await seedPost(english), await seedPost(english)]
    await runPostLanguageBackfill({} as ClaimedJob)

    const results = await titles(ids, 'en')
    expect(results.map((r) => r.status)).toEqual(['same_language', 'same_language'])
    expect(await body(ids[0], 'en')).toEqual({ postId: ids[0], status: 'same_language' })
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('still sends a reader of another language to the model', async () => {
    const id = await seedPost(english)
    await runPostLanguageBackfill({} as ClaimedJob)
    mockChat.mockResolvedValue(titleAnswer([id]))

    await titles([id], 'fr')
    expect(mockChat).toHaveBeenCalledTimes(1)
    expect(titlesSentToModel()).toContain('Dark mode for the dashboard')
  })

  it('a post not yet named still goes to the model, as before', async () => {
    const id = await seedPost(english)
    mockChat.mockResolvedValue({ titles: [{ id, sameLanguage: true, title: english.title }] })

    await titles([id], 'en')
    expect(mockChat).toHaveBeenCalledTimes(1)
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
