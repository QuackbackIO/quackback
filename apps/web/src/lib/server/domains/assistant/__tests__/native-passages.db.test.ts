import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  principal,
  posts,
  boards,
  changelogEntries,
  helpCenterCategories,
  helpCenterArticles,
  assistantNativePassages as passages,
  eq,
  sql,
} from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { splitPendingPassages } from '../native-passages'
import { embedNativePassages } from '../native-passage-embed'
import { retrieveKbArticles } from '../retrieval'
import { retrievePosts } from '../posts-retrieval'
import { retrieveChangelogEntries } from '../changelog-retrieval'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/changelog/changelog.audience', () => ({
  isChangelogOpenToAnonymous: async () => true,
}))
vi.mock('@/lib/server/domains/ai/models', () => ({ getEmbeddingModel: () => 'test-model' }))
const vector = (index: number) => Array.from({ length: 1536 }, (_, i) => Number(i === index))
const generate = vi.fn(async (text: string): Promise<number[] | null> =>
  text.includes('zebrafact') ? vector(0) : vector(1)
)
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (text: string) => generate(text),
}))
vi.mock('@/lib/server/domains/help-center/help-center-embedding.service', () => ({
  generateKbQueryEmbedding: (text: string) => generate(text),
}))
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select().from(passages).limit(0)
  },
})

const body =
  'A regular opening sentence. '.repeat(420) +
  '\n\n# Exceptions\nThe zebrafact refund deadline is nine days.'
async function seed() {
  const principalId = createId('principal'),
    categoryId = createId('kb_category'),
    boardId = createId('board')
  await testDb.insert(principal).values({ id: principalId, createdAt: new Date() })
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId, name: 'Billing', slug: categoryId, isPublic: true })
  await testDb.insert(boards).values({ id: boardId, name: 'Requests', slug: boardId })
  const fields = { title: 'Billing', content: body, principalId }
  const publishedAt = new Date(Date.now() - 10000)
  const [article] = await testDb
    .insert(helpCenterArticles)
    .values({ ...fields, categoryId, slug: categoryId, publishedAt })
    .returning({ id: helpCenterArticles.id })
  await testDb.insert(posts).values({ ...fields, boardId, moderationState: 'published' })
  await testDb.insert(changelogEntries).values({ ...fields, publishedAt })
  await splitPendingPassages()
  return article.id
}
describe.skipIf(!fixture.available)('native knowledge passages', () => {
  beforeEach(async () => {
    await fixture.begin()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('finds a late section on each source without embeddings and invalidates it on edit', async () => {
    const id = await seed()
    generate.mockResolvedValue(null)
    for (const rows of [
      await retrieveKbArticles('zebrafact'),
      await retrievePosts('zebrafact', 'team'),
      await retrieveChangelogEntries('zebrafact', 'public'),
    ]) {
      expect(rows[0]?.content).toContain('Exceptions\n\nThe zebrafact')
    }
    await testDb
      .update(helpCenterArticles)
      .set({ content: body.replace('zebrafact', 'penguinfact') })
      .where(eq(helpCenterArticles.id, id))
    expect(await retrieveKbArticles('zebrafact')).toEqual([])
    await splitPendingPassages()
    expect((await retrieveKbArticles('penguinfact'))[0]?.content).toContain('nine days')
    await testDb
      .update(helpCenterArticles)
      .set({ publishedAt: null })
      .where(eq(helpCenterArticles.id, id))
    expect(await retrieveKbArticles('penguinfact')).toEqual([])
    await testDb.delete(helpCenterArticles).where(eq(helpCenterArticles.id, id))
    expect(await testDb.select().from(passages).where(eq(passages.articleId, id))).toEqual([])
  })
  it('does not queue drafts for embedding and ignores obsolete jobs', async () => {
    const [entry] = await testDb
      .insert(changelogEntries)
      .values({ title: 'Draft', content: body })
      .returning({ id: changelogEntries.id })
    await splitPendingPassages()
    const jobs = () =>
      testDb.execute<{ payload: Record<string, unknown> }>(sql`
      SELECT j.payload FROM job_queue j JOIN assistant_native_passages c ON j.payload->>'markerId'=c.id::text
      JOIN changelog_entries e ON e.id=c.changelog_id
      WHERE j.queue='assistant-native-embed' AND e.title='Draft' AND e.content=${body}`)
    expect(await jobs()).toHaveLength(0)
    await testDb
      .update(changelogEntries)
      .set({ publishedAt: new Date() })
      .where(eq(changelogEntries.id, entry.id))
    await splitPendingPassages()
    const [old] = await jobs()
    await testDb
      .update(changelogEntries)
      .set({ content: 'Short replacement.' })
      .where(eq(changelogEntries.id, entry.id))
    generate.mockClear()
    await embedNativePassages({ payload: old.payload } as ClaimedJob)
    expect(generate).not.toHaveBeenCalled()
    expect(await testDb.select().from(passages).where(eq(passages.changelogId, entry.id))).toEqual(
      []
    )
  })
  it('retrieves by passage vector alone and respects publication changes', async () => {
    const id = await seed()
    generate.mockImplementation(async (text) =>
      text.includes('zebrafact') ? vector(0) : vector(1)
    )
    const jobs = await testDb.execute<{ payload: Record<string, unknown> }>(
      sql`SELECT payload FROM job_queue WHERE queue='assistant-native-embed'`
    )
    expect(jobs.length).toBeGreaterThanOrEqual(3)
    for (const job of jobs) await embedNativePassages({ payload: job.payload } as ClaimedJob)
    generate.mockResolvedValue(vector(0))
    for (const rows of [
      await retrieveKbArticles('unrelatedtoken'),
      await retrievePosts('unrelatedtoken', 'team'),
      await retrieveChangelogEntries('unrelatedtoken', 'public'),
    ]) {
      expect(rows[0]?.content).toContain('nine days')
    }
    await testDb
      .update(helpCenterArticles)
      .set({ publishedAt: null })
      .where(eq(helpCenterArticles.id, id))
    expect(await retrieveKbArticles('unrelatedtoken')).toEqual([])
  })
})
