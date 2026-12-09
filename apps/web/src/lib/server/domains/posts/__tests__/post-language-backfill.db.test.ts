/**
 * Real-Postgres proof of the post language backfill: it names the language of
 * posts that have none, on this server and with no model call; it leaves
 * alone posts it is not sure of, posts already named and deleted posts; it
 * walks past a full batch of posts it cannot name; running it again changes
 * nothing; and it does nothing with post translation off.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const knobs = vi.hoisted(() => ({ translatePosts: true }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async () => ({ mainLanguage: 'en', translatePosts: knobs.translatePosts }),
}))
const mockChat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, boards, eq, inArray, isNotNull, posts, principal, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { POST_LANGUAGE_BATCH, runPostLanguageBackfill } from '../post-language-backfill'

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

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  mockChat.mockReset()
  knobs.translatePosts = true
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
    await testDb
      .insert(posts)
      .values(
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

  it('does nothing with post translation off', async () => {
    knobs.translatePosts = false
    const id = await seedPost()
    await run()
    expect(await languageOf(id)).toBeNull()
  })
})
