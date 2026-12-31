/**
 * Suggestions by meaning, against the real schema. The id column already reads
 * as a `post_` id, so converting it again made every answer with a match a 500.
 * A post that was merged, deleted, or whose board was deleted is not suggested.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'

const { generateEmbedding } = vi.hoisted(() => ({ generateEmbedding: vi.fn() }))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: vi.fn().mockResolvedValue({ principalId: 'principal_test', role: 'admin' }),
}))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({ generateEmbedding }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, posts, principal, sql, user } from '@/lib/server/db'
import { Route } from '../suggest'

const GET = (
  Route.options as unknown as {
    server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> } }
  }
).server.handlers.GET

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: posts.id, embedding: posts.embedding }).from(posts).limit(0)
  },
})

const DIMENSIONS = 1536
/** Unit vectors on different axes share nothing: their similarity is 0. */
const axis = (index: number) => Array.from({ length: DIMENSIONS }, (_, i) => (i === index ? 1 : 0))

async function seedPost(
  title: string,
  embedding: number[],
  overrides: Partial<typeof posts.$inferInsert> = {},
  boardDeletedAt: Date | null = null
) {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Author' })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'user', type: 'user', createdAt: new Date() })
  const [board] = await testDb
    .insert(boards)
    .values({ slug: `b-${principalId.slice(-12)}`, name: 'Ideas', deletedAt: boardDeletedAt })
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({
      boardId: board.id,
      title,
      content: '',
      principalId,
      embedding: sql`${`[${embedding.join(',')}]`}::vector`,
      ...overrides,
    })
    .returning()
  return post
}

async function suggest(text: string) {
  const res = await GET({
    request: new Request(`http://test/api/v1/apps/suggest?text=${encodeURIComponent(text)}`),
  })
  const body = (await res.json()) as { data?: { posts: Record<string, unknown>[] } }
  return { status: res.status, posts: body.data?.posts }
}

describe.skipIf(!fixture.available)('GET /api/v1/apps/suggest', () => {
  beforeEach(async () => {
    await fixture.begin()
    // An HNSW graph full of rolled-back rows can miss the fresh ones: read the table.
    await testDb.execute(sql`set local enable_indexscan = off`)
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('answers with the id, similarity and board of a similar post that is still open to link', async () => {
    const near = await seedPost('Dark mode', axis(7))
    await seedPost('Export to CSV', axis(8))
    await seedPost('Dark mode, deleted', axis(7), { deletedAt: new Date() })
    await seedPost('Dark mode, removed by a moderator', axis(7), { moderationState: 'deleted' })
    await seedPost('Dark mode, merged', axis(7), { canonicalPostId: near.id })
    await seedPost('Dark mode, on a deleted board', axis(7), {}, new Date())
    generateEmbedding.mockResolvedValue(axis(7))

    const { status, posts: found } = await suggest('night theme')

    expect(status).toBe(200)
    expect(found).toEqual([
      { id: near.id, title: 'Dark mode', voteCount: 0, similarity: 1, board: { name: 'Ideas' } },
    ])
    expect(near.id).toMatch(/^post_/)
  })

  it('answers with no posts when nothing is similar', async () => {
    await seedPost('Export to CSV', axis(8))
    generateEmbedding.mockResolvedValue(axis(7))

    expect(await suggest('night theme')).toEqual({ status: 200, posts: [] })
  })
})
