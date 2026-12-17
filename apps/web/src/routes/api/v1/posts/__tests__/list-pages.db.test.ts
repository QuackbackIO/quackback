import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, posts, principal, sql, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { Route } from '../index'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth: vi.fn(async () => ({})) }))

const fixture = await createDbTestFixture()
const boardId = createId('board')
const author = createId('principal')
const userId = createId('user')

async function seed(timestamps: string[]) {
  await testDb.insert(user).values({ id: userId, name: 'Author' })
  await testDb
    .insert(principal)
    .values({ id: author, userId, role: 'admin', type: 'user', createdAt: new Date() })
  await testDb
    .insert(boards)
    .values({ id: boardId, name: 'Paging', slug: boardId, access: DEFAULT_BOARD_ACCESS })
  await testDb.insert(posts).values(
    timestamps.map((stamp, n) => ({
      boardId,
      principalId: author,
      title: 'Post ' + n,
      content: 'Example',
      voteCount: n % 2,
      createdAt: sql`${stamp}::timestamptz`,
    }))
  )
}

type Page = {
  data: { id: string; title: string }[]
  meta: { pagination: { hasMore: boolean; cursor: string | null } }
}
async function get(params: Record<string, string>): Promise<Page> {
  const query = new URLSearchParams({ boardId, ...params })
  const request = new Request('https://example.test/api/v1/posts?' + query)
  type Handler = (ctx: { request: Request }) => Promise<Response>
  const route = Route.options as unknown as { server: { handlers: { GET: Handler } } }
  const response = await route.server.handlers.GET({ request })
  expect(response.status).toBe(200)
  return response.json()
}

describe.skipIf(!fixture.available)('GET /posts at PostgreSQL timestamp precision', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('includes the last microsecond of a day and respects offset timestamps', async () => {
    await seed([
      '2024-02-29T23:59:59.999699Z',
      '2024-02-29T23:59:59.999700Z',
      '2024-02-29T23:59:59.999999Z',
      '2024-03-01T00:00:00.000000Z',
    ])
    const range = await get({
      sort: 'oldest',
      dateFrom: '2024-03-01T00:59:59.999700+01:00',
      dateTo: '2024-02-29',
    })
    expect(range.data.map((post) => post.title)).toEqual(['Post 1', 'Post 2'])
    const instant = '2024-02-29T23:59:59.999700Z'
    expect(
      (await get({ dateFrom: instant, dateTo: instant })).data.map((post) => post.title)
    ).toEqual(['Post 1'])
  })
  it('ignores a malformed bound and matches nothing for reversed bounds', async () => {
    await seed(['2024-02-29T12:00:00Z', '2024-03-01T12:00:00Z'])
    const titles = async (params: Record<string, string>) =>
      (await get({ sort: 'oldest', ...params })).data.map((post) => post.title)
    expect(await titles({ dateFrom: 'notadate' })).toEqual(['Post 0', 'Post 1'])
    expect(await titles({ dateFrom: 'notadate', dateTo: '2024-02-29' })).toEqual(['Post 0'])
    expect(await titles({ dateFrom: '2024-03-01', dateTo: '2024-02-29' })).toEqual([])
  })
  it.each(['oldest', 'newest', 'votes'])(
    'paginates by %s when votes and timestamps tie',
    async (sort) => {
      // Five different instants in one millisecond, with duplicates at each.
      await seed(
        Array.from({ length: 17 }, (_, n) => '2024-02-29T03:04:05.12300' + ((n * 3) % 5) + 'Z')
      )
      const expected = (await get({ sort, limit: '17' })).data.map((post) => post.id)
      expect(expected).toHaveLength(17)
      const seen: string[] = []
      let cursor: string | null = null
      for (let page = 0; page < 6; page++) {
        const result: Page = await get({ sort, limit: '3', ...(cursor ? { cursor } : {}) })
        seen.push(...result.data.map((post) => post.id))
        expect(result.meta.pagination.hasMore).toBe(page < 5)
        cursor = result.meta.pagination.cursor
      }
      expect(seen).toEqual(expected)
      expect(cursor).toBeNull()
    }
  )
})
