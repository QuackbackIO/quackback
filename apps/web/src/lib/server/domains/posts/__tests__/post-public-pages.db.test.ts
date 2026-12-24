import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, posts, principal, user } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async () => {
  const { getProductFlagUpdate } = await import('@/lib/shared/types/settings')
  return { getFeatureFlags: async () => getProductFlagUpdate('changelog', false) }
})
import { listPublicPosts, listPublicPostsWithVotesAndAvatars } from '../post.public'
import { ANONYMOUS_ACTOR as ANONYMOUS } from '@/lib/server/policy'

const fixture = await createDbTestFixture()
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function author(): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Kaye', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'user', type: 'user', createdAt: new Date() })
  return principalId
}

// Keep the primary scores fixed. Every post is less than one day old,
// so Trending divides each vote count by one throughout the test.
it.each(['new', 'top', 'trending', 'relevance'] as const)(
  'keeps tied posts on exactly one public page for %s',
  async (sort) => {
    const boardSlug = 'pages-' + createId('board').slice(-8)
    const [board] = await testDb
      .insert(boards)
      .values({ name: 'Ideas', slug: boardSlug })
      .returning()
    const principalId = await author()
    const now = Date.now()
    const rows = await testDb
      .insert(posts)
      .values(
        Array.from({ length: 73 }, (_, i) => ({
          boardId: board!.id as BoardId,
          principalId,
          title: 'Idea ' + i,
          content: 'Description',
          voteCount: i % 13 === 0 ? 8 : 4,
          createdAt: new Date(now - (i % 3) * 3600000),
          pinnedAt: i % 17 === 0 ? new Date(now - 1000) : null,
        }))
      )
      .returning({
        id: posts.id,
        createdAt: posts.createdAt,
        pinnedAt: posts.pinnedAt,
        votes: posts.voteCount,
      })

    const expected = rows
      .sort(
        (a, b) =>
          Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)) ||
          (sort === 'new' ? 0 : b.votes - a.votes) ||
          b.createdAt.getTime() - a.createdAt.getTime() ||
          (a.id > b.id ? -1 : a.id < b.id ? 1 : 0)
      )
      .map((row) => row.id)
    for (const list of [listPublicPosts, listPublicPostsWithVotesAndAvatars]) {
      const seen = []
      for (let page = 1; page <= 5; page++) {
        const result = await list({ boardSlug, page, limit: 16, sort, actor: ANONYMOUS })
        expect(result.hasMore).toBe(page < 5)
        seen.push(...result.items.map((row) => row.id))
      }
      expect(new Set(seen).size).toBe(rows.length)
      expect(seen).toEqual(expected)
    }
  }
)
