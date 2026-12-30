import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type BoardId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, eq } from 'drizzle-orm'
import {
  boards,
  mergeSuggestions,
  posts,
  postTagAssignments,
  postTags,
  principal,
  user,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
import { listInboxPosts } from '../post.inbox'
import { withInboxSearchMode } from '../post.inbox.search'
import type { InboxPostListParams } from '../post.types'

const fixture = await createDbTestFixture()
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

/** A board of its own, so the seeded posts never match. */
async function boardWith(
  ideas: Array<{ title: string; content?: string; votes?: number }>
): Promise<BoardId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Kaye', email: `${userId}@example.com` })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'user',
    displayName: 'Kaye',
    createdAt: new Date(),
  })
  const slug = `search-${createId('board').slice(-8)}`
  const [row] = await testDb.insert(boards).values({ name: 'Ideas', slug }).returning()
  const boardId = row!.id as BoardId
  for (const { title, content = 'x', votes = 0 } of ideas) {
    await testDb.insert(posts).values({ boardId, principalId, title, content, voteCount: votes })
  }
  return boardId
}

async function postIn(boardId: BoardId, title: string) {
  const [row] = await testDb
    .select()
    .from(posts)
    .where(and(eq(posts.boardId, boardId), eq(posts.title, title)))
  return row!.id
}

async function search(
  boardId: BoardId,
  query: string,
  sort: InboxPostListParams['sort'] = 'votes',
  limit = 50
) {
  const params = await withInboxSearchMode({ boardIds: [boardId], search: query, sort, limit })
  const titles: string[] = []
  let cursor: string | undefined
  do {
    const page = await listInboxPosts({ ...params, cursor })
    titles.push(...page.items.map((p) => p.title))
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return titles
}

it('says how a search was widened', async () => {
  const boardId = await boardWith([{ title: 'Zapier integration' }, { title: 'CSV export' }])
  const mode = async (query: string) =>
    (await withInboxSearchMode({ boardIds: [boardId], search: query })).searchMode
  expect(await mode('zap')).toBe('all')
  expect(await mode('csv export option')).toBe('most')
  expect(await mode('integraton')).toBe('similar')
  expect(await mode('xyzzy')).toBe('all')
})

it('finds posts with most of the words, or a close spelling, when none has them all', async () => {
  const boardId = await boardWith([{ title: 'Zapier integration' }, { title: 'CSV export' }])
  expect(await search(boardId, 'csv export option')).toEqual(['CSV export'])
  expect(await search(boardId, 'zappier')).toEqual(['Zapier integration'])
})

it('ranks by best match, title above details', async () => {
  const boardId = await boardWith([
    { title: 'Webhooks', content: 'Like the Zapier integration has', votes: 99 },
    { title: 'Zapier integration', votes: 0 },
  ])
  expect(await search(boardId, 'zapier', 'relevance')).toEqual(['Zapier integration', 'Webhooks'])
  expect(await search(boardId, 'zapier', 'votes')).toEqual(['Webhooks', 'Zapier integration'])
})

it('pages a best match list without repeating or skipping a post', async () => {
  const boardId = await boardWith([
    { title: 'Export to Sheets', votes: 3 },
    { title: 'CSV export', votes: 1 },
    { title: 'CSV export', votes: 1 },
    { title: 'Export reports as CSV files', votes: 9 },
    { title: 'Export', content: 'csv please', votes: 5 },
    { title: 'Bulk export', votes: 1 },
  ])
  for (const query of ['csv export', 'export', 'csv export option']) {
    const whole = await search(boardId, query, 'relevance')
    expect(whole.length).toBeGreaterThan(2)
    expect(await search(boardId, query, 'relevance', 2)).toEqual(whole)
  }
  const similar = await search(boardId, 'exporrt', 'relevance')
  expect(similar.length).toBeGreaterThan(2)
  expect(await search(boardId, 'exporrt', 'relevance', 1)).toEqual(similar)
})

it('filters before paging search results and loads the related data in page order', async () => {
  const boardId = await boardWith([
    { title: 'Red', content: 'Dahlia', votes: 1 },
    { title: 'Pink', content: 'Dahlia', votes: 3 },
    { title: 'Gold', content: 'Dahlia', votes: 3 },
    { title: 'Untagged', content: 'Dahlia', votes: 50 },
    { title: 'Other flower', content: 'Rose', votes: 60 },
  ])
  // Equal dates and tied votes make the final ID ordering observable.
  const records = await testDb
    .update(posts)
    .set({ createdAt: new Date('2024-01-01T00:00:00Z') })
    .where(eq(posts.boardId, boardId))
    .returning({ id: posts.id, title: posts.title, votes: posts.voteCount })
  const [tag] = await testDb
    .insert(postTags)
    .values({ name: `flowers-${boardId}` })
    .returning()
  const tagged = records.filter((p) => p.title !== 'Untagged')
  await testDb
    .insert(postTagAssignments)
    .values(tagged.map((p) => ({ postId: p.id, tagId: tag!.id })))
  const matching = tagged.filter((p) => p.title !== 'Other flower')
  const oldest = matching.map((p) => p.id).sort()
  const byVotes = matching
    .sort((a, b) => b.votes - a.votes || b.id.localeCompare(a.id))
    .map((p) => p.id)
  for (const sort of ['oldest', 'newest', 'votes', 'priority', 'relevance'] as const) {
    const params = { boardIds: [boardId], tagIds: [tag!.id], search: 'dahlia', sort, limit: 2 }
    const first = await listInboxPosts(params)
    expect(first.items).toHaveLength(2)
    expect(first.hasMore).toBe(true)
    expect(first.nextCursor).toBe(first.items[1]!.id)
    const last = await listInboxPosts({ ...params, cursor: first.nextCursor!, strictCursor: true })
    expect(last.items).toHaveLength(1)
    expect(last.hasMore).toBe(false)
    expect(last.nextCursor).toBeNull()
    const items = [...first.items, ...last.items]
    const expected =
      sort === 'oldest' ? oldest : sort === 'newest' ? [...oldest].reverse() : byVotes
    expect(
      items.map((p) => p.id),
      sort
    ).toEqual(expected)
    for (const item of items) {
      expect(item.board?.id).toBe(boardId)
      expect(item.authorName).toBe('Kaye')
      expect(item.tags).toMatchObject([{ id: tag!.id, autoTagged: false }])
    }
  }
})

it('answers a very long word, or many long words, instead of failing', async () => {
  const boardId = await boardWith([{ title: 'Zapier integration' }])
  const many = Array.from({ length: 20 }, (_, i) => `${'w'.repeat(30)}${i}`).join(' ')
  for (const query of ['a'.repeat(2000), many]) {
    expect(await search(boardId, query, 'relevance')).toEqual([])
    expect(await search(boardId, query, 'votes', 1)).toEqual([])
  }
  expect(await search(boardId, 'integrati', 'relevance')).toEqual(['Zapier integration'])
})

it('lists newest first under best match when there is no search', async () => {
  const boardId = await boardWith([{ title: 'First' }, { title: 'Second' }])
  const titles = await search(boardId, '', 'relevance')
  expect(titles.sort()).toEqual(['First', 'Second'])
})

it('widens within the posts with pending duplicates when that filter is on', async () => {
  const boardId = await boardWith([
    { title: 'Zapier sync' },
    { title: 'Zappier sync' },
    { title: 'Webhooks' },
  ])
  // Only the misspelled post has a pending duplicate.
  await testDb.insert(mergeSuggestions).values({
    sourcePostId: await postIn(boardId, 'Zappier sync'),
    targetPostId: await postIn(boardId, 'Webhooks'),
    vectorScore: 0.9,
    ftsScore: 0.5,
    hybridScore: 0.8,
    llmConfidence: 0.9,
  })
  const mode = async (pendingDuplicates: boolean) =>
    (await withInboxSearchMode({ boardIds: [boardId], search: 'zapier' }, { pendingDuplicates }))
      .searchMode
  expect(await mode(false)).toBe('all')
  expect(await mode(true)).toBe('similar')
})
