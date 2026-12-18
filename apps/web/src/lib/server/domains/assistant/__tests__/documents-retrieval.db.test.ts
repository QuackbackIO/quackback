/**
 * Real-DB coverage for document retrieval over passages: a long document is
 * split into passages at ingest, and retrieval returns the passage that
 * answers the question as the excerpt, not the start of the file. Documents
 * with no passages yet (rows from before passages existed, until the startup
 * backfill reaches them) are still found, whole-row, as before.
 *
 * The embedding provider is replaced by a deterministic bag-of-topics vector,
 * so the semantic arm is real pgvector cosine over real rows.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

/** Words the fake embedding model understands; each is one dimension. */
const TOPICS = ['router', 'invoice', 'password', 'garden']
const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))
vi.mock('@/lib/server/storage/s3', () => ({
  isS3Usable: () => false,
  uploadObject: vi.fn(),
  generateStorageKey: vi.fn(),
  generatePresignedUploadUrl: vi.fn(),
  getStorageSigningSecret: vi.fn(),
  getS3Object: vi.fn(),
  deleteObject: vi.fn(),
}))

function topicVector(text: string): number[] {
  const v = new Array<number>(1536).fill(0)
  const lower = text.toLowerCase()
  TOPICS.forEach((topic, i) => {
    if (lower.includes(topic)) v[i] = 1
  })
  // A small constant so text with no topic is not a zero vector.
  v[1535] = 0.05
  return v
}

import { assistantDocuments, assistantKnowledgeChunks, eq } from '@/lib/server/db'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  createAssistantDocumentFromBytes,
  DOCX_MIME_TYPE,
  type CreateFromBytesInput,
} from '../document.service'
import { ingestAssistantDocumentFile } from '../document-ingest'
import { documentsKnowledgeSource } from '../documents-retrieval'
import { embedKnowledgeChunks } from '../knowledge-chunks.service'
import type { AssistantDocumentId } from '@quackback/ids'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

const DEEP_FACT = 'To reset the zephyrine router, hold the power button for thirty seconds.'

/** Unrelated filler paragraphs, each about 520 characters. */
function filler(part: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    Array.from(
      { length: 8 },
      (_, j) => `${part} ${i} note ${j} describes the cabinet hinges and shelf spacing.`
    ).join(' ')
  )
}

/** A Word document: about 8,000 characters of filler, then the fact, then more filler. */
function manualDocx(): Uint8Array {
  const paragraphs = [
    ...filler('Chapter', 16),
    'Troubleshooting',
    DEEP_FACT,
    ...filler('Appendix', 6),
  ]
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${body}</w:body></w:document>`
  return zipSync({ 'word/document.xml': strToU8(documentXml) })
}

/** Upload a file and run its ingest job, as the queue would; returns the stored row. */
async function ingestAssistantDocument(input: CreateFromBytesInput) {
  const staged = await createAssistantDocumentFromBytes(input)
  await ingestAssistantDocumentFile(staged.id, staged.fileVersion)
  const [row] = await testDb
    .select()
    .from(assistantDocuments)
    .where(eq(assistantDocuments.id, staged.id))
  return row
}

async function ingestManual(title = 'Device manual') {
  return ingestAssistantDocument({
    title,
    fileName: 'manual.docx',
    mimeType: DOCX_MIME_TYPE,
    bytes: manualDocx(),
    createdById: null,
    availability: { agent: true, copilot: true },
  })
}

describe.skipIf(!fixture.available)('document retrieval over passages (real DB)', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    mockGenerateEmbedding.mockResolvedValue(null)
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('ingest stores the document in passages, the fact well past the first 5,000 characters', async () => {
    const doc = await ingestManual()
    expect(doc.content.indexOf(DEEP_FACT)).toBeGreaterThan(5_000)

    const chunks = await testDb
      .select()
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.documentId, doc.id))
    expect(chunks.length).toBeGreaterThan(4)
    const withFact = chunks.filter((c) => c.content.includes(DEEP_FACT))
    expect(withFact.length).toBeGreaterThan(0)
    expect(withFact[0].heading).toBe('Troubleshooting')
  })

  it('keyword search returns the deep passage as the excerpt, not the start of the file', async () => {
    const doc = await ingestManual()

    const items = await documentsKnowledgeSource.retrieve('zephyrine router', 'public', {
      topK: 5,
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: doc.id,
      sourceType: 'document',
      title: 'Device manual',
      citation: { type: 'document', id: doc.id, title: 'Device manual', url: '' },
    })
    expect(items[0].excerpt).toContain(DEEP_FACT)
    expect(items[0].excerpt).not.toContain('Chapter 0 note 0')
  })

  it('semantic search returns the deep passage when the words do not match', async () => {
    mockGenerateEmbedding.mockImplementation(async (text: string) => topicVector(text))
    const doc = await ingestManual()
    await embedKnowledgeChunks({ kind: 'document', id: doc.id })

    const items = await documentsKnowledgeSource.retrieve('my router keeps dropping', 'public', {
      topK: 5,
    })

    expect(items.map((i) => i.id)).toEqual([doc.id])
    expect(items[0].excerpt).toContain(DEEP_FACT)
    expect(items[0].score).toBeGreaterThan(0.5)
  })

  it('a passage with no embedding yet ranks on the whole document embedding', async () => {
    mockGenerateEmbedding.mockImplementation(async (text: string) => topicVector(text))
    // Passages are written, but the embed job has not run.
    const doc = await ingestManual()

    const items = await documentsKnowledgeSource.retrieve('my router keeps dropping', 'public', {
      topK: 5,
    })

    expect(items.map((i) => i.id)).toEqual([doc.id])
    expect(items[0].score).toBeGreaterThan(0)
  })

  it('still finds a document with no passages, whole-row, as before', async () => {
    const [legacy] = await testDb
      .insert(assistantDocuments)
      .values({
        title: 'Legacy policy',
        fileName: 'legacy.pdf',
        mimeType: 'application/pdf',
        content: 'Quillfeather refunds are available within 30 days of purchase.',
      })
      .returning()

    const items = await documentsKnowledgeSource.retrieve('quillfeather refunds', 'team', {
      topK: 5,
    })

    expect(items.map((i) => i.id)).toEqual([legacy.id])
    expect(items[0].excerpt).toContain('Quillfeather refunds are available')
  })

  it('returns chunked and unchunked documents together', async () => {
    const doc = await ingestManual('Zephyrine router manual')
    const [legacy] = await testDb
      .insert(assistantDocuments)
      .values({
        title: 'Zephyrine quick start',
        fileName: 'legacy.pdf',
        mimeType: 'application/pdf',
        content: 'Plug in the zephyrine router and wait for the light.',
      })
      .returning()

    const items = await documentsKnowledgeSource.retrieve('zephyrine router', 'public', {
      topK: 5,
    })

    expect(new Set(items.map((i) => i.id))).toEqual(new Set([doc.id, legacy.id]))
  })

  it('never returns a soft-deleted document, though its passages remain', async () => {
    const doc = await ingestManual()
    await testDb
      .update(assistantDocuments)
      .set({ deletedAt: new Date() })
      .where(eq(assistantDocuments.id, doc.id as AssistantDocumentId))

    const items = await documentsKnowledgeSource.retrieve('zephyrine router', 'public', {
      topK: 5,
    })
    expect(items).toEqual([])
  })
})
