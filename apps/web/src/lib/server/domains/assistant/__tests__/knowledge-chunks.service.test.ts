/**
 * Writing and embedding passages, on a real database rolled back after each
 * test. The embedding provider and its configuration are stand-ins.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))
const mockGetOpenAI = vi.fn()
vi.mock('@/lib/server/domains/ai/config', () => ({ getOpenAI: () => mockGetOpenAI() }))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))

import { assistantDocuments, assistantKnowledgeChunks, asc, eq } from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { runKnowledgeEmbedJob, writeKnowledgeChunks } from '../knowledge-chunks.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

const VECTOR = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))

/** A document of about 30 passages, chunked but not embedded. */
async function seedDocument() {
  const text = Array.from(
    { length: 60 },
    (_, i) =>
      `Paragraph ${i}. ${'The pump manual explains one more maintenance step in detail. '.repeat(12)}`
  ).join('\n\n')
  const [doc] = await testDb
    .insert(assistantDocuments)
    .values({ title: 'Pump manual', fileName: 'p.pdf', mimeType: 'application/pdf', content: text })
    .returning()
  const written = await writeKnowledgeChunks(testDb, { kind: 'document', id: doc.id }, text)
  return { doc, written }
}

function job(payload: Record<string, unknown>): ClaimedJob {
  return { payload, attempts: 1, maxAttempts: 3 } as unknown as ClaimedJob
}

async function passages(documentId: string) {
  return testDb
    .select({
      ordinal: assistantKnowledgeChunks.ordinal,
      model: assistantKnowledgeChunks.embeddingModel,
    })
    .from(assistantKnowledgeChunks)
    .where(eq(assistantKnowledgeChunks.documentId, documentId as never))
    .orderBy(asc(assistantKnowledgeChunks.ordinal))
}

describe.skipIf(!fixture.available)('knowledge passages', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    mockGetOpenAI.mockReturnValue({})
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('rewriting a parent replaces its passages rather than adding to them', async () => {
    const { doc, written } = await seedDocument()
    expect(written).toBeGreaterThan(20)
    await writeKnowledgeChunks(testDb, { kind: 'document', id: doc.id }, 'Short replacement.')
    expect(await passages(doc.id)).toHaveLength(1)
  })

  it('the embed job embeds every passage of its document, with the title as context', async () => {
    mockGenerateEmbedding.mockResolvedValue(VECTOR)
    const { doc, written } = await seedDocument()

    await runKnowledgeEmbedJob(job({ documentId: doc.id }))

    const rows = await passages(doc.id)
    expect(rows).toHaveLength(written)
    expect(rows.every((r) => r.model === 'test-embedding-model')).toBe(true)
    expect(mockGenerateEmbedding).toHaveBeenCalledTimes(written)
    expect(mockGenerateEmbedding).toHaveBeenCalledWith(
      expect.stringMatching(/^Pump manual\n\n/),
      expect.objectContaining({ pipelineStep: 'assistant_knowledge_chunk_embedding' })
    )
  })

  it('a provider outage stops the run early and throws, so the queue retries', async () => {
    mockGenerateEmbedding.mockResolvedValue(null)
    const { doc, written } = await seedDocument()

    await expect(runKnowledgeEmbedJob(job({ documentId: doc.id }))).rejects.toThrow(
      /still unembedded/
    )
    // Stopped after a handful of failures, not one call per passage.
    expect(mockGenerateEmbedding.mock.calls.length).toBeLessThan(written / 2)
    expect((await passages(doc.id)).every((r) => r.model === null)).toBe(true)
  })

  it('with embeddings unconfigured there is nothing to retry', async () => {
    mockGetOpenAI.mockReturnValue(null)
    mockGenerateEmbedding.mockResolvedValue(null)
    const { doc } = await seedDocument()

    await expect(runKnowledgeEmbedJob(job({ documentId: doc.id }))).resolves.toBeUndefined()
  })

  it('a soft-deleted document is not embedded', async () => {
    mockGenerateEmbedding.mockResolvedValue(VECTOR)
    const { doc } = await seedDocument()
    await testDb
      .update(assistantDocuments)
      .set({ deletedAt: new Date() })
      .where(eq(assistantDocuments.id, doc.id))

    await runKnowledgeEmbedJob(job({ documentId: doc.id }))
    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })
})
