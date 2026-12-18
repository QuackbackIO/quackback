// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ChangelogId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, sql } from '@/lib/server/db'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { embedChangelogEntryOnPublish } from '../changelog-embedding.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: vi.fn(),
}))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntries.id }).from(changelogEntries).limit(0)
  },
})

async function storedVector(id: ChangelogId) {
  const [row] = await testDb
    .select({
      revision: changelogEntries.textRevision,
      vector: sql<number[]>`(${changelogEntries.embedding}::real[])[1:2]`,
    })
    .from(changelogEntries)
    .where(eq(changelogEntries.id, id))
  return row
}

describe.skipIf(!fixture.available)('changelog embedding writes', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('keeps the edited entry vector when the original embedding finishes last', async () => {
    const id = createId('changelog')
    await testDb.insert(changelogEntries).values({
      id,
      title: 'Release',
      content: 'Offline maps',
      locale: 'en',
      publishedAt: new Date(Date.now() - 1000),
    })
    const first = Promise.withResolvers<number[]>()
    const tail = Array<number>(1534).fill(0)
    vi.mocked(generateEmbedding)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce([0, 1, ...tail])
    const earlier = embedChangelogEntryOnPublish(id)
    try {
      await vi.waitFor(() => expect(generateEmbedding).toHaveBeenCalledOnce())
      await testDb
        .update(changelogEntries)
        .set({ content: 'Audio clips', textRevision: 2 })
        .where(eq(changelogEntries.id, id))
      await embedChangelogEntryOnPublish(id)
      expect(await storedVector(id)).toEqual({ revision: 2, vector: [0, 1] })
    } finally {
      first.resolve([1, 0, ...tail])
      await earlier
    }
    expect(vi.mocked(generateEmbedding).mock.calls.map(([text]) => text)).toEqual([
      'Release\n\nOffline maps',
      'Release\n\nAudio clips',
    ])
    expect(await storedVector(id)).toEqual({ revision: 2, vector: [0, 1] })
  })
})
