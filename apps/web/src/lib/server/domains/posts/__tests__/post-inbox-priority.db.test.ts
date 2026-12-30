import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'

// The usual rollback fixture freezes now() for the entire test. A real
// inbox read runs each statement in its own transaction. Use a temporary
// table on one connection so those statements see the same test rows.
const pool = postgres(requireTestDatabaseUrl(), { max: 1, prepare: false })
const database = createDbFromSql(pool)
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: database,
}))
const { listInboxPosts } = await import('../post.inbox')
const boardId = createId('board')

beforeAll(async () => {
  await pool`CREATE TEMP TABLE posts (LIKE public.posts INCLUDING DEFAULTS INCLUDING GENERATED)`
  await pool`
    INSERT INTO pg_temp.posts (id, board_id, principal_id, title, content, created_at, vote_count)
    SELECT gen_random_uuid(), ${toUuid(boardId)}, gen_random_uuid(), 'Priority ' || n, '',
           now() - CASE WHEN n >= 4 THEN (27 + n) * interval '1 day'
                        ELSE interval '1 hour' + n * interval '1 microsecond' END,
           CASE WHEN n IN (4, 5) THEN 9 ELSE 0 END
    FROM generate_series(1, 6) AS n
  `
})
afterAll(() => pool.end())

for (const search of [undefined, 'Priority']) {
  it(`returns each post once in priority order ${search ? 'with' : 'without'} search`, async () => {
    const expected = [
      'Priority 1',
      'Priority 2',
      'Priority 3',
      'Priority 4',
      'Priority 5',
      'Priority 6',
    ]
    for (const limit of [1, 2, 3, 5]) {
      const titles: string[] = []
      let cursor: string | undefined
      // Bound the loop even if a single-item page returns its own cursor.
      for (let i = 0; i < expected.length; i += limit) {
        const page = await listInboxPosts({
          boardIds: [boardId],
          sort: 'priority',
          search,
          limit,
          cursor,
        })
        titles.push(...page.items.map((item) => item.title))
        cursor = page.nextCursor ?? undefined
        if (!cursor) break
      }
      expect(titles).toEqual(expected)
      expect(cursor).toBeUndefined()
    }
  })
}
