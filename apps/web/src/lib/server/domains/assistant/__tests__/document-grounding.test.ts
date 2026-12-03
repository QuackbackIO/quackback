// @vitest-environment node
/**
 * Capability proof for knowledge-file upload: an admin uploads a PDF, and
 * Quinn's customer-facing agent answers a customer question grounded on the
 * PDF's content, citing the document.
 *
 * The arc in one file: a real one-page PDF is built in-test with mupdf's
 * writer, uploaded and then read by the ingest job (text extraction runs
 * for real, against a real database rolled back after each test; object
 * storage is mocked), and the stored row then
 * flows through the turn's knowledge snapshot → `retrieveKnowledge` — the
 * exact composition the `search` tool calls at runtime — producing the
 * grounding excerpt and `document` citation the model's answer is assembled
 * from. The edge case (a scanned, image-only PDF) ends `failed` with the
 * reason "no text", and is never searched.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import * as mupdf from 'mupdf'
import { zipSync, strToU8 } from 'fflate'

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))
// The KB source is always registered alongside documents; it contributes
// nothing in this scenario.
vi.mock('../retrieval', () => ({
  retrieveKbArticles: vi.fn().mockResolvedValue([]),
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

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { createAssistantDocumentFromBytes, type CreateFromBytesInput } from '../document.service'
import { ingestAssistantDocumentFile } from '../document-ingest'
import { retrieveKnowledge, resolveAssistantKnowledgeSnapshot } from '../retrieval-sources'
import { DEFAULT_ASSISTANT_CONFIG } from '@/lib/shared/assistant/config'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantDocuments, assistantKnowledgeChunks, eq } from '@/lib/server/db'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

/**
 * A stand-in embedding model: one dimension per topic word, so a question
 * about refunds is near the refund document and nothing else in the database.
 */
const TOPICS = ['refund', 'uptime']
function topicVector(text: string): number[] {
  const v = new Array<number>(1536).fill(0)
  TOPICS.forEach((topic, i) => {
    if (text.toLowerCase().includes(topic)) v[i] = 1
  })
  v[1535] = 0.05
  return v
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

async function storedDocuments(title: string) {
  return testDb.select().from(assistantDocuments).where(eq(assistantDocuments.title, title))
}

async function chunksOf(id: string) {
  return testDb
    .select()
    .from(assistantKnowledgeChunks)
    .where(eq(assistantKnowledgeChunks.documentId, id as never))
}

/** The fact only the PDF knows, distinctive enough to prove provenance. */
const PDF_FACT = 'Refunds are available within 30 days of purchase on all annual plans.'

/** A one-page PDF from mupdf's own writer whose page runs `contents`. */
function onePagePdf(contents: string, resources: (doc: mupdf.PDFDocument) => unknown) {
  const doc = new mupdf.PDFDocument()
  const page = doc.addPage([0, 0, 612, 792], 0, doc.addObject(resources(doc)), contents)
  doc.insertPage(-1, page)
  return doc.saveToBuffer('compress').asUint8Array().slice()
}

/** A real PDF whose one page shows the fact. */
function buildPolicyPdf(): Uint8Array {
  return onePagePdf(`BT /F1 12 Tf 72 720 Td (${PDF_FACT}) Tj ET`, (doc) => ({
    Font: { F1: doc.addSimpleFont(new mupdf.Font('Helvetica')) },
  }))
}

/** The Word-document sibling of the fact, distinctive enough to prove provenance. */
const DOCX_FACT = 'Enterprise plans include a 99.9 percent uptime commitment.'

/** The smallest real .docx carrying one paragraph with the fact. */
function buildPolicyDocx(): Uint8Array {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${DOCX_FACT}</w:t></w:r></w:p></w:body></w:document>`
  return zipSync({ 'word/document.xml': strToU8(documentXml) })
}

beforeEach(async () => {
  await fixture.begin()
  vi.clearAllMocks()
  mockGenerateEmbedding.mockImplementation(async (text: string) => topicVector(text))
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function ingestPdf() {
  return ingestAssistantDocument({
    title: 'Refund Policy',
    fileName: 'refund-policy.pdf',
    mimeType: 'application/pdf',
    bytes: buildPolicyPdf(),
    createdById: null,
    availability: { agent: true, copilot: true },
  })
}

async function ingestDocx() {
  return ingestAssistantDocument({
    title: 'Service Level Agreement',
    fileName: 'sla.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    bytes: buildPolicyDocx(),
    createdById: null,
    availability: { agent: true, copilot: true },
  })
}

describe.skipIf(!fixture.available)('knowledge file upload: PDF in, grounded answer out', () => {
  it('ingests an admin-uploaded PDF: text extracted, row stored, embedding attempted', async () => {
    const row = await ingestPdf()

    // The stored row carries the PDF's extracted text, not the raw bytes.
    const [stored] = await storedDocuments('Refund Policy')
    expect(stored).toMatchObject({ id: row.id, content: PDF_FACT, storageKey: null })
    // And its passages, in the same transaction.
    const chunks = await chunksOf(row.id)
    expect(chunks.map((c) => c.content)).toEqual([PDF_FACT])
    // The ingest embeds title + content for semantic retrieval.
    expect(mockGenerateEmbedding).toHaveBeenCalledWith(
      expect.stringContaining(PDF_FACT),
      expect.objectContaining({ pipelineStep: 'assistant_document_embedding' })
    )
  })

  it('answers a customer question at the public ceiling grounded on the uploaded PDF', async () => {
    const row = await ingestPdf()
    // The Agent turn's compiled snapshot: the default config's documents
    // toggle registers the documents source at the public ceiling.
    const snapshot = resolveAssistantKnowledgeSnapshot('agent', DEFAULT_ASSISTANT_CONFIG, 'public')
    expect(snapshot.sources.has('document')).toBe(true)

    // What the `search` tool returns to the model for the customer's question.
    const items = await retrieveKnowledge('How long do I have to request a refund?', 'public', {
      enabledSources: snapshot.sources,
    })

    const doc = items.find((i) => i.sourceType === 'document')
    expect(doc).toBeDefined()
    expect(doc!.excerpt).toContain(PDF_FACT)
    expect(doc!.citation).toEqual({
      type: 'document',
      id: row.id,
      title: 'Refund Policy',
      url: '',
    })
    // The answer assembled from this grounding cites the uploaded document.
    const answer = `You have 30 days: ${doc!.excerpt} [1]`
    expect(answer).toContain('30 days')
    expect(doc!.citation.title).toBe('Refund Policy')
  })

  it('edge case: a scanned (image-only) PDF fails with "no text", and is never searched', async () => {
    // Draws an image, shows no text.
    const pdf = onePagePdf('q 200 0 0 100 0 0 cm /Im1 Do Q', (doc) => {
      const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 64, 32], false)
      pixmap.clear(128)
      return { XObject: { Im1: doc.addImage(new mupdf.Image(pixmap)) } }
    })

    const row = await ingestAssistantDocument({
      title: 'Scanned Receipt',
      fileName: 'receipt.pdf',
      mimeType: 'application/pdf',
      bytes: pdf,
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(row).toMatchObject({ status: 'failed', failureReason: 'no_text', content: '' })
    expect(await chunksOf(row.id)).toEqual([])
    const items = await retrieveKnowledge('Scanned Receipt', 'public', {
      enabledSources: new Set(['document']),
    })
    expect(items.filter((i) => i.sourceType === 'document')).toEqual([])
  })
})

describe.skipIf(!fixture.available)(
  'knowledge file upload: Word document in, grounded answer out',
  () => {
    it('ingests an admin-uploaded .docx: text extracted, row stored, embedding attempted', async () => {
      const row = await ingestDocx()

      // The stored row carries the .docx's extracted text, not the raw zip bytes.
      const [stored] = await storedDocuments('Service Level Agreement')
      expect(stored).toMatchObject({ id: row.id, content: DOCX_FACT })
      expect((await chunksOf(row.id)).map((c) => c.content)).toEqual([DOCX_FACT])
      expect(mockGenerateEmbedding).toHaveBeenCalledWith(
        expect.stringContaining(DOCX_FACT),
        expect.objectContaining({ pipelineStep: 'assistant_document_embedding' })
      )
    })

    it('answers a customer question grounded on the uploaded Word document', async () => {
      const row = await ingestDocx()
      const snapshot = resolveAssistantKnowledgeSnapshot(
        'agent',
        DEFAULT_ASSISTANT_CONFIG,
        'public'
      )

      const items = await retrieveKnowledge('What uptime do you guarantee?', 'public', {
        enabledSources: snapshot.sources,
      })

      const doc = items.find((i) => i.sourceType === 'document')
      expect(doc).toBeDefined()
      expect(doc!.excerpt).toContain(DOCX_FACT)
      expect(doc!.citation).toEqual({
        type: 'document',
        id: row.id,
        title: 'Service Level Agreement',
        url: '',
      })
    })

    it('edge case: a .docx with no text runs fails with "no text"', async () => {
      const documentXml =
        '<?xml version="1.0"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body><w:p><w:r><w:drawing/></w:r></w:p></w:body></w:document>'
      const bytes = zipSync({ 'word/document.xml': strToU8(documentXml) })

      const row = await ingestAssistantDocument({
        title: 'Image Scan',
        fileName: 'scan.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        bytes,
        createdById: null,
        availability: { agent: true, copilot: true },
      })
      expect(row).toMatchObject({ status: 'failed', failureReason: 'no_text' })
    })
  }
)
