/**
 * Real-Postgres proof of the post language jobs: the backfill names the
 * language of posts that have none, on this server and with no model call;
 * it leaves alone posts it is not sure of, posts already named and deleted
 * posts; it walks past a full batch of posts it cannot name; running it again
 * changes nothing. One post is named after it is written. Neither loads the
 * detector with post translation off or unavailable, both read the setting
 * fresh, and an edit made while a post is being named wins.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const knobs = vi.hoisted(() => ({ translatePosts: true, canTranslate: true }))
const settingsReads = vi.hoisted(() => [] as Array<string | undefined>)
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async (freshness?: string) => {
    settingsReads.push(freshness)
    return { mainLanguage: 'en', translatePosts: knobs.translatePosts }
  },
}))
vi.mock('@/lib/server/domains/posts/post-translation.limits', () => ({
  translationsCanBeMade: async () => knobs.canTranslate,
}))
vi.mock('@/lib/server/domains/posts/post-language.detect', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/server/domains/posts/post-language.detect')>()
  return { ...original, detectPostLanguage: vi.fn(original.detectPostLanguage) }
})
const mockChat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, boards, eq, inArray, isNotNull, posts, principal, sql, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { detectPostLanguage } from '../post-language.detect'
import { POST_LANGUAGE_BATCH, runPostLanguageBackfill } from '../post-language.jobs'
import { runPostLanguageName } from '../post-language-name-queue'
import { POST_LANGUAGE_NAME_QUEUE, queuePostLanguageNaming } from '../post-language.queue'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: posts.contentLanguage }).from(posts).limit(0)
  },
})

let author: PrincipalId
let board: BoardId

async function seedPost(values: Partial<typeof posts.$inferInsert> = {}): Promise<PostId> {
  const id = createId('post')
  await testDb.insert(posts).values({
    id,
    boardId: board,
    title: 'Dark mode for the dashboard',
    content: 'It would be great to have a dark mode, my eyes hurt when I work at night.',
    principalId: author,
    ...values,
  })
  return id
}

async function languageOf(id: PostId): Promise<string | null> {
  const [row] = await testDb
    .select({ language: posts.contentLanguage })
    .from(posts)
    .where(eq(posts.id, id))
  return row.language
}

const run = () => runPostLanguageBackfill({} as ClaimedJob)
const nameOne = (postId: PostId) =>
  runPostLanguageName({ payload: { postId } } as unknown as ClaimedJob)
const detect = vi.mocked(detectPostLanguage)

async function queuedNamings(): Promise<number> {
  const rows = await testDb.execute<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM job_queue WHERE queue = ${POST_LANGUAGE_NAME_QUEUE}`
  )
  return rows[0].n
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  mockChat.mockReset()
  detect.mockClear()
  settingsReads.length = 0
  knobs.translatePosts = true
  knobs.canTranslate = true
  author = createId('principal')
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Author', email: `${author}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: author, userId, type: 'user', role: 'user', createdAt: new Date() })
  board = createId('board')
  await testDb
    .insert(boards)
    .values({ id: board, name: 'Ideas', slug: String(board), access: DEFAULT_BOARD_ACCESS })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('post language backfill', () => {
  it('names the posts it is sure of, leaves the rest, and calls no model', async () => {
    const english = await seedPost()
    const german = await seedPost({
      title: 'Dunkelmodus für das Dashboard',
      content: 'Bitte einen Dunkelmodus, abends tun mir beim Arbeiten die Augen weh.',
    })
    const unsure = await seedPost({ title: 'Dark mode', content: '' })
    const named = await seedPost({ contentLanguage: 'fr' })
    const deleted = await seedPost({ deletedAt: new Date() })

    await run()
    expect(await languageOf(english)).toBe('en')
    expect(await languageOf(german)).toBe('de')
    expect(await languageOf(unsure)).toBeNull()
    expect(await languageOf(named)).toBe('fr')
    expect(await languageOf(deleted)).toBeNull()

    await run()
    expect(await languageOf(english)).toBe('en')
    expect(await languageOf(unsure)).toBeNull()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('walks past a full batch of posts it cannot name', async () => {
    const ids: PostId[] = []
    for (let i = 0; i <= POST_LANGUAGE_BATCH; i++) ids.push(createId('post'))
    // The walk goes by id: the one post it can name comes after a full batch.
    const [last, ...unsure] = [...ids].sort((a, b) => toUuid(b).localeCompare(toUuid(a)))
    await testDb.insert(posts).values(
      unsure.map((id) => ({
        id,
        boardId: board,
        title: 'Dark mode',
        content: '',
        principalId: author,
      }))
    )
    await seedPost({ id: last })

    await run()
    expect(await languageOf(last)).toBe('en')
    const named = await testDb
      .select({ id: posts.id })
      .from(posts)
      .where(and(inArray(posts.id, unsure), isNotNull(posts.contentLanguage)))
    expect(named).toEqual([])
  })

  it('names a bug report by its prose, not the English log pasted in it', async () => {
    const report = await seedPost({
      title: 'Fehler beim Export',
      content:
        'Seit dem letzten Update bricht der Export jedes Mal ab, wenn ich viele Beiträge exportiere:\n' +
        "TypeError: Cannot read properties of undefined (reading 'id')\n" +
        '    at PostList.render (post-list.tsx:88:21)\n' +
        '    at renderWithHooks (react-dom.js:1:2)',
    })
    await run()
    expect(await languageOf(report)).toBe('de')
  })

  it('reads the setting fresh, not from a cache another process may hold', async () => {
    await seedPost()
    await run()
    expect(settingsReads.length).toBeGreaterThan(0)
    expect(settingsReads.every((freshness) => freshness === 'fresh')).toBe(true)
  })

  it('does nothing with post translation off', async () => {
    knobs.translatePosts = false
    const id = await seedPost()
    await run()
    expect(await languageOf(id)).toBeNull()
    expect(detect).not.toHaveBeenCalled()
  })

  it('does not load the detector when the workspace cannot translate', async () => {
    knobs.canTranslate = false
    const id = await seedPost()
    await run()
    expect(await languageOf(id)).toBeNull()
    expect(detect).not.toHaveBeenCalled()
  })

  it('keeps an edit made while the post was being named', async () => {
    const id = await seedPost()
    const actual =
      await vi.importActual<typeof import('../post-language.detect')>('../post-language.detect')
    // The walk covers every unnamed post in the database, including ones
    // another test file has committed meanwhile, so act on this post only.
    detect.mockImplementation(async (post) => {
      const language = await actual.detectPostLanguage(post)
      if ((post as { id?: PostId }).id === id) {
        // The author edits the post meanwhile; the edit clears its language.
        await testDb
          .update(posts)
          .set({ title: 'Mode sombre', content: 'Un mode sombre, s’il vous plaît.' })
          .where(eq(posts.id, id))
      }
      return language
    })
    try {
      await run()
    } finally {
      detect.mockImplementation(actual.detectPostLanguage)
    }
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({ id }))
    expect(await languageOf(id)).toBeNull()
  })

  it('keeps a language the post page named while the detector was reading', async () => {
    const id = await seedPost()
    detect.mockImplementationOnce(async () => {
      await testDb.update(posts).set({ contentLanguage: 'fr' }).where(eq(posts.id, id))
      return 'en'
    })
    await run()
    expect(await languageOf(id)).toBe('fr')
  })
})

describe('naming one post after it is written', () => {
  it('names the post, and calls no model', async () => {
    const english = await seedPost()
    const unsure = await seedPost({ title: 'Dark mode', content: '' })
    await nameOne(english)
    await nameOne(unsure)
    expect(await languageOf(english)).toBe('en')
    expect(await languageOf(unsure)).toBeNull()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('leaves a post already named, and reads the setting fresh', async () => {
    const id = await seedPost({ contentLanguage: 'fr' })
    await nameOne(id)
    expect(await languageOf(id)).toBe('fr')
    expect(settingsReads).toEqual(['fresh'])
  })

  it('does not load the detector with post translation off or unavailable', async () => {
    const id = await seedPost()
    knobs.translatePosts = false
    await nameOne(id)
    knobs.translatePosts = true
    knobs.canTranslate = false
    await nameOne(id)
    expect(await languageOf(id)).toBeNull()
    expect(detect).not.toHaveBeenCalled()
  })

  it('is queued after a write only while post translation is on and available', async () => {
    const id = await seedPost()
    const before = await queuedNamings()
    await queuePostLanguageNaming(id)
    expect(await queuedNamings()).toBe(before + 1)
    knobs.translatePosts = false
    await queuePostLanguageNaming(id)
    knobs.translatePosts = true
    knobs.canTranslate = false
    await queuePostLanguageNaming(id)
    expect(await queuedNamings()).toBe(before + 1)
  })
})
