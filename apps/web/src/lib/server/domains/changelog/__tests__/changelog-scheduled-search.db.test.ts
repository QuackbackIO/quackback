// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, sql } from '@/lib/server/db'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { dispatchChangelogPublished } from '@/lib/server/events/dispatch'
import { runHookJob } from '@/lib/server/events/hook-job'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { updateChangelog } from '../changelog.service'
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
vi.mock('@/lib/server/events/dispatch', async (original) => ({
  ...(await original<typeof import('@/lib/server/events/dispatch')>()),
  dispatchChangelogPublished: vi.fn(),
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../changelog-upkeep', () => ({ queueChangelogDrafts: vi.fn() }))
vi.mock('../changelog-embedding.service', { spy: true })

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntries.id }).from(changelogEntries).limit(0)
  },
})

describe.skipIf(!fixture.available)('scheduled changelog search', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('indexes a scheduled edit once it goes live without announcing it again', async () => {
    const id = createId('changelog')
    const original = new Date(Date.now() - 86_400_000)
    const tail = Array<number>(1534).fill(0)
    const oldVector = [1, 0, ...tail]
    await testDb.insert(changelogEntries).values({
      id,
      title: 'Release',
      content: 'Offline maps',
      locale: 'en',
      publishedAt: original,
      notifiedAt: original,
      embedding: sql`${`[${oldVector.join(',')}]`}::vector`,
      embeddingUpdatedAt: original,
    })
    vi.mocked(generateEmbedding).mockResolvedValue([0, 1, ...tail])
    const deliver = async () => {
      await runHookJob({
        payload: {
          hookType: '__changelog_publish__',
          event: null,
          target: null,
          config: { changelogId: id },
        },
      } as unknown as ClaimedJob)
      // Wait for the same best-effort work the worker starts in the background.
      await Promise.all(vi.mocked(embedChangelogEntryOnPublish).mock.results.map((r) => r.value))
    }
    await updateChangelog(id, {
      content: 'Audio clips',
      publishState: { type: 'scheduled', publishAt: new Date(Date.now() + 60_000) },
    })
    await deliver()
    expect(generateEmbedding).not.toHaveBeenCalled()

    // Move the release time past the worker clock without a real-time wait.
    await testDb
      .update(changelogEntries)
      .set({ publishedAt: new Date(Date.now() - 1000) })
      .where(eq(changelogEntries.id, id))
    await deliver()
    const [row] = await testDb
      .select({
        vector: sql<number[]>`(${changelogEntries.embedding}::real[])[1:2]`,
      })
      .from(changelogEntries)
      .where(eq(changelogEntries.id, id))
    expect(row?.vector).toEqual([0, 1])

    await deliver()
    expect(vi.mocked(generateEmbedding).mock.calls.map(([text]) => text)).toEqual([
      'Release\n\nAudio clips',
    ])
    expect(dispatchChangelogPublished).not.toHaveBeenCalled()
  })
})
