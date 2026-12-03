// @vitest-environment node
/**
 * Real-DB coverage for background document ingest: an upload writes a
 * `processing` row and its file, the ingest job reads it to `ready` (text,
 * passages, an embed job) or to `failed` with the reason the settings page
 * shows, Replace file re-reads under the same id, and a job for a replaced
 * or deleted file writes nothing.
 *
 * Object storage is mocked so both paths run: no storage (upload parts in
 * the database) and storage (the job reads the object back).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as mupdf from 'mupdf'
import { zipSync, strToU8 } from 'fflate'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: vi.fn(async () => null),
}))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))

/** In-memory object storage, switched on per test, and the workspace tokens are bound to. */
const objects = new Map<string, Uint8Array>()
const storage = { usable: false, workspace: 'one', keys: 0 }
/**
 * What a test forces on the ingest job's PDF read: a deadline already past
 * (to make it time out), or a worker script that cannot start. The real
 * worker reads the file otherwise; the request is passed through as given.
 */
const pdfRead = vi.hoisted(() => ({
  deadlineAt: undefined as number | undefined,
  workerUrl: undefined as URL | undefined,
}))
vi.mock('@/lib/server/domains/files/preview/sandbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/domains/files/preview/sandbox')>()
  return {
    ...actual,
    readPdfTextInWorker: (
      request: Parameters<typeof actual.readPdfTextInWorker>[0],
      options: Parameters<typeof actual.readPdfTextInWorker>[1] = {}
    ) =>
      actual.readPdfTextInWorker(
        pdfRead.deadlineAt === undefined ? request : { ...request, deadlineAt: pdfRead.deadlineAt },
        pdfRead.workerUrl === undefined ? options : { ...options, workerUrl: pdfRead.workerUrl }
      ),
  }
})
const mockGetS3Object = vi.fn(async (key: string, range?: string) => {
  const bytes = objects.get(key)
  if (!bytes) throw new Error('NoSuchKey')
  const body = range ? bytes.subarray(0, 1) : bytes
  return {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body)
        controller.close()
      },
    }),
    contentType: 'application/octet-stream',
    contentLength: body.byteLength,
    contentRange: range ? `bytes 0-0/${bytes.byteLength}` : undefined,
  }
})
vi.mock('@/lib/server/storage/s3', () => ({
  isS3Usable: () => storage.usable,
  uploadObject: vi.fn(async (key: string, body: Uint8Array) => {
    objects.set(key, body)
    return `https://storage.test/${key}`
  }),
  generateStorageKey: (prefix: string, name: string) => `${prefix}/test/${++storage.keys}-${name}`,
  workspaceBind: (message: string) => `ws:${storage.workspace}|${message}`,
  generatePresignedUploadUrl: vi.fn(async (key: string) => ({
    uploadUrl: `/api/storage/${key}?sig=x`,
    publicUrl: `https://storage.test/${key}`,
    key,
  })),
  getStorageSigningSecret: () => 'test-signing-secret',
  getS3Object: (key: string, range?: string) => mockGetS3Object(key, range),
  deleteObject: vi.fn(async (key: string) => {
    objects.delete(key)
  }),
}))

import {
  assistantDocuments,
  assistantDocumentPendingUploads,
  assistantDocumentUploadParts,
  assistantKnowledgeChunks,
  principal,
  user,
  eq,
  inArray,
  sql,
} from '@/lib/server/db'
import { createId, type AssistantDocumentId, type PrincipalId } from '@quackback/ids'
import {
  confirmAssistantDocumentUpload,
  startAssistantDocumentUpload,
} from '../document-signed-upload'
import {
  createAssistantDocumentFromBytes,
  deleteAssistantDocument,
  dismissAssistantDocumentReplacement,
  renameAssistantDocument,
  DocumentIngestError,
  DOCUMENT_UPLOAD_PART_BYTES,
  stageAssistantDocument,
} from '../document.service'
import { ingestAssistantDocumentFile, runDocumentIngestJob } from '../document-ingest'
import { listAssistantDocuments } from '../document-list'
import { setAssistantDocumentAvailability } from '../document-availability'
import {
  STALE_PENDING_UPLOAD_MS,
  STALE_UPLOAD_PARTS_MS,
  hasStaleUploads,
  sweepStaleUploads,
} from '../document-upload-sweep'
import { documentsKnowledgeSource } from '../documents-retrieval'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { PreviewDependencyError } from '@/lib/server/domains/files/preview/result'
import { KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS } from '@/lib/shared/assistant/knowledge-documents'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: assistantDocumentUploadParts.documentId })
      .from(assistantDocumentUploadParts)
      .limit(0)
  },
})

const PDF = 'application/pdf'
/** Real exported PDFs, kept with the PDF reader's tests. */
const PDF_FIXTURES = join(__dirname, '../../files/preview/__tests__/fixtures')
/** One A4 page from Chrome's page.pdf(). */
const CHROME_PDF = join(PDF_FIXTURES, 'chrome-returns.pdf')
/** One page exported by LibreOffice Writer, as from a Word file. */
const LIBREOFFICE_PDF = join(PDF_FIXTURES, 'libreoffice-warranty.pdf')
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/**
 * A one-page PDF from mupdf's own writer whose page shows `text`; `save`
 * is the writer's options (for example, encryption).
 */
function textPdf(text: string, save = 'compress'): Uint8Array {
  const doc = new mupdf.PDFDocument()
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'))
  const resources = doc.addObject({ Font: { F1: font } })
  doc.insertPage(
    -1,
    doc.addPage([0, 0, 612, 792], 0, resources, `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`)
  )
  return doc.saveToBuffer(save).asUint8Array().slice()
}

/** A scanned page: one image and a content stream that only draws it. */
function scannedPdf(): Uint8Array {
  const doc = new mupdf.PDFDocument()
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, 64, 64], false)
  pixmap.clear(128)
  const image = doc.addImage(new mupdf.Image(pixmap))
  const resources = doc.addObject({ XObject: { Im1: image } })
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, resources, 'q 612 0 0 792 0 0 cm /Im1 Do Q'))
  return doc.saveToBuffer('compress').asUint8Array().slice()
}

function textDocx(text: string): Uint8Array {
  const xml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
  return zipSync({ 'word/document.xml': strToU8(xml) })
}

async function rowOf(id: string) {
  const [row] = await testDb
    .select()
    .from(assistantDocuments)
    .where(eq(assistantDocuments.id, id as AssistantDocumentId))
  return row
}

async function chunksOf(id: string) {
  return testDb
    .select({ content: assistantKnowledgeChunks.content })
    .from(assistantKnowledgeChunks)
    .where(eq(assistantKnowledgeChunks.documentId, id as AssistantDocumentId))
}

async function partsOf(id: string) {
  return testDb
    .select({ part: assistantDocumentUploadParts.part })
    .from(assistantDocumentUploadParts)
    .where(eq(assistantDocumentUploadParts.documentId, id as AssistantDocumentId))
}

async function jobKeys(queue: string, id: string): Promise<string[]> {
  const rows = await testDb.execute<{ dedupe_key: string }>(
    sql`SELECT dedupe_key FROM job_queue WHERE queue = ${queue} AND dedupe_key LIKE ${`%${id}%`} ORDER BY dedupe_key`
  )
  return [...rows].map((r) => r.dedupe_key)
}

function claimed(payload: Record<string, unknown>, attempts: number): ClaimedJob {
  return {
    id: 1,
    jobId: 'job-test',
    queue: 'assistant-document-ingest',
    dedupeKey: null,
    payload,
    workspaceKey: null,
    attempts,
    maxAttempts: 3,
    leaseToken: 'lease',
  } as unknown as ClaimedJob
}

async function seedUploader(): Promise<PrincipalId> {
  const userId = createId('user')
  const principalId = createId('principal')
  await testDb
    .insert(user)
    .values({ id: userId, name: 'Una Uploader', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  return principalId
}

beforeEach(async () => {
  await fixture.begin()
  vi.clearAllMocks()
  objects.clear()
  storage.usable = false
  storage.workspace = 'one'
  pdfRead.deadlineAt = undefined
  pdfRead.workerUrl = undefined
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe.skipIf(!fixture.available)('document upload and ingest (real DB)', () => {
  it('an upload is stored as processing with its file in parts, and queues one ingest job', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'Warranty terms.pdf',
      mimeType: PDF,
      bytes: textPdf('Warranty covers two years.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    expect(await rowOf(staged.id)).toMatchObject({
      title: 'Warranty terms',
      status: 'processing',
      content: '',
      storageKey: null,
      fileVersion: 1,
    })
    expect(await partsOf(staged.id)).toEqual([{ part: 0 }])
    expect(await jobKeys('assistant-document-ingest', staged.id)).toEqual([`${staged.id}:v1`])
    // Not searchable until read.
    expect(await documentsKnowledgeSource.retrieve('Warranty', 'public', { topK: 5 })).toEqual([])
  })

  it('splits a large file into parts and reads it back whole', async () => {
    const text = 'Spare parts ship within five days.'
    const pdf = textPdf(text)
    // Pad past one part with a comment line the extractor ignores.
    const padded = new Uint8Array(DOCUMENT_UPLOAD_PART_BYTES + 1000)
    padded.set(pdf)
    padded.fill(0x20, pdf.byteLength)
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'parts.pdf',
      mimeType: PDF,
      bytes: padded,
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect((await partsOf(staged.id)).length).toBe(2)

    const outcome = await ingestAssistantDocumentFile(staged.id, 1)
    expect(outcome).toMatchObject({ kind: 'ready' })
    expect((await rowOf(staged.id)).content).toBe(text)
  })

  it('the job reads a PDF to ready: text, page count, passages, an embed job, parts gone', async () => {
    const staged = await createAssistantDocumentFromBytes({
      title: 'Warranty',
      fileName: 'warranty.pdf',
      mimeType: PDF,
      bytes: textPdf('Warranty covers two years of parts and labour.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    await runDocumentIngestJob(claimed({ documentId: staged.id, fileVersion: 1 }, 1))

    expect(await rowOf(staged.id)).toMatchObject({
      status: 'ready',
      failureReason: null,
      pageCount: 1,
      content: 'Warranty covers two years of parts and labour.',
    })
    expect(await chunksOf(staged.id)).toEqual([
      { content: 'Warranty covers two years of parts and labour.' },
    ])
    expect(await partsOf(staged.id)).toEqual([])
    expect(await jobKeys('assistant-knowledge-embed', staged.id)).toEqual([
      `document:${staged.id}:v1`,
    ])
    const items = await documentsKnowledgeSource.retrieve('parts and labour', 'public', { topK: 5 })
    expect(items.map((i) => i.id)).toEqual([staged.id])
  })

  it('reads a PDF printed by a browser, whose text is hex glyph ids in a Type0 font', async () => {
    // Chrome's page.pdf(), as Word, Google Docs and macOS export too: an
    // Identity-H font with a ToUnicode map, text shown as <hex> strings.
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'returns.pdf',
      mimeType: PDF,
      bytes: new Uint8Array(readFileSync(CHROME_PDF)),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    const row = await rowOf(staged.id)
    expect(row).toMatchObject({ status: 'ready', pageCount: 1 })
    expect(row.content).toContain('Refunds are paid within 14 days of the return arriving.')
    expect(row.content).toContain('Gift cards are valid for 37 months.')
  })

  it('reads a PDF exported by LibreOffice Writer', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'warranty.pdf',
      mimeType: PDF,
      bytes: new Uint8Array(readFileSync(LIBREOFFICE_PDF)),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    const row = await rowOf(staged.id)
    expect(row).toMatchObject({ status: 'ready', pageCount: 1 })
    expect(row.content).toContain('Every rocket is covered for 37 months from delivery.')
  })

  it('reads a Word document too', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'sla.docx',
      mimeType: DOCX,
      bytes: textDocx('Uptime is 99.9 percent.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    expect(await rowOf(staged.id)).toMatchObject({ content: 'Uptime is 99.9 percent.' })
  })

  it('a scanned PDF fails with "no_text" and keeps no passages', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'Signed contract scan.pdf',
      mimeType: PDF,
      bytes: scannedPdf(),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'no_text',
    })
    expect(await rowOf(staged.id)).toMatchObject({ status: 'failed', failureReason: 'no_text' })
    expect(await chunksOf(staged.id)).toEqual([])
    expect(await partsOf(staged.id)).toEqual([])
  })

  it('a password-protected PDF fails with "password_protected"', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'locked.pdf',
      mimeType: PDF,
      bytes: textPdf('Secret terms.', 'encrypt=aes-256,user-password=open,owner-password=own'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'password_protected',
    })
    expect(await rowOf(staged.id)).toMatchObject({
      status: 'failed',
      failureReason: 'password_protected',
      content: '',
    })
  })

  it('a PDF encrypted with only an owner password opens without one, so it is read', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'no-print.pdf',
      mimeType: PDF,
      bytes: textPdf('Open to read.', 'encrypt=aes-256,owner-password=own'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    expect(await rowOf(staged.id)).toMatchObject({ content: 'Open to read.' })
  })

  it('a file that starts like a PDF but is not one fails with "unreadable"', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'broken.pdf',
      mimeType: PDF,
      bytes: strToU8('%PDF-1.7\nnothing a reader can use'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'unreadable',
    })
  })

  it('a Word file that is not a readable archive fails with "unreadable"', async () => {
    // Starts like a zip, but nothing after the signature is.
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8])
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'broken.docx',
      mimeType: DOCX,
      bytes,
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'unreadable',
    })
  })

  it('a document whose parts are missing fails with "upload_incomplete"', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'gone.pdf',
      mimeType: PDF,
      bytes: textPdf('Anything.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await testDb
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, staged.id))
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'upload_incomplete',
    })
  })

  it('bytes that are not what the upload claims fail with "unsupported_type"', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'real.pdf',
      mimeType: PDF,
      bytes: textPdf('Anything.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await testDb
      .update(assistantDocumentUploadParts)
      .set({ bytes: Buffer.from('GIF89a not a pdf at all') })
      .where(eq(assistantDocumentUploadParts.documentId, staged.id))
    await testDb
      .update(assistantDocuments)
      .set({ byteSize: 23 })
      .where(eq(assistantDocuments.id, staged.id))
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'unsupported_type',
    })
  })

  it('a storage fault is retried, and on the last attempt the document fails as "unreadable"', async () => {
    storage.usable = true
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'stored.pdf',
      mimeType: PDF,
      bytes: textPdf('Stored in the bucket.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect(await partsOf(staged.id)).toEqual([])
    mockGetS3Object
      .mockRejectedValueOnce(new Error('storage down'))
      .mockRejectedValueOnce(new Error('storage down'))

    const job = { documentId: staged.id, fileVersion: 1 }
    await expect(runDocumentIngestJob(claimed(job, 1))).rejects.toThrow('storage down')
    expect((await rowOf(staged.id)).status).toBe('processing')

    await runDocumentIngestJob(claimed(job, 3))
    expect(await rowOf(staged.id)).toMatchObject({ status: 'failed', failureReason: 'unreadable' })
  })

  it('with object storage, the job reads the stored object', async () => {
    storage.usable = true
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'stored.pdf',
      mimeType: PDF,
      bytes: textPdf('Stored in the bucket.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect((await rowOf(staged.id)).storageKey).toMatch(/^assistant-documents\//)
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    expect((await rowOf(staged.id)).content).toBe('Stored in the bucket.')
  })
})

describe.skipIf(!fixture.available)('upload limits', () => {
  it('refuses a file over 50 MB before storing anything', async () => {
    const bytes = new Uint8Array(50 * 1024 * 1024 + 1)
    bytes.set(textPdf('x'))
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'huge.pdf',
        mimeType: PDF,
        bytes,
        createdById: null,
        availability: { agent: true, copilot: true },
      })
    ).rejects.toThrow(/too large/)
    await expect(
      startAssistantDocumentUpload({
        fileName: 'huge.pdf',
        mimeType: PDF,
        byteSize: 50 * 1024 * 1024 + 1,
        principalId: createId('principal'),
      })
    ).rejects.toThrow(DocumentIngestError)
    expect(
      await testDb
        .select()
        .from(assistantDocuments)
        .where(eq(assistantDocuments.fileName, 'huge.pdf'))
    ).toEqual([])
  })

  it('accepts a file of exactly 50 MB', async () => {
    const bytes = new Uint8Array(50 * 1024 * 1024)
    bytes.set(textPdf('Edge of the limit.'))
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'edge.pdf',
      mimeType: PDF,
      bytes,
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    expect((await rowOf(staged.id)).byteSize).toBe(50 * 1024 * 1024)
  })

  it('refuses a type that is not PDF or Word, and bytes that do not match the type', async () => {
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        bytes: new Uint8Array(Buffer.from('hello')),
        createdById: null,
        availability: { agent: true, copilot: true },
      })
    ).rejects.toThrow(/PDF or Word/)
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'fake.pdf',
        mimeType: PDF,
        bytes: new Uint8Array(Buffer.from('GIF89a')),
        createdById: null,
        availability: { agent: true, copilot: true },
      })
    ).rejects.toThrow(DocumentIngestError)
  })

  it('without object storage, start sends the browser to the direct upload route', async () => {
    expect(
      await startAssistantDocumentUpload({
        fileName: 'a.pdf',
        mimeType: PDF,
        byteSize: 1000,
        principalId: createId('principal'),
      })
    ).toEqual({ mode: 'direct', uploadUrl: '/api/admin/assistant/documents/upload' })
  })

  it('a signed upload is confirmed only by the session it was signed for, with the size read from storage', async () => {
    storage.usable = true
    const uploader = await seedUploader()
    const start = await startAssistantDocumentUpload({
      fileName: 'manual.pdf',
      mimeType: PDF,
      byteSize: 10,
      principalId: uploader,
    })
    if (start.mode !== 'presigned') throw new Error('expected a signed upload')
    const pdf = textPdf('Signed upload text.')
    objects.set(start.key, pdf)
    const confirm = {
      key: start.key,
      ticket: start.ticket,
      fileName: 'manual.pdf',
      mimeType: PDF,
      availability: { agent: true, copilot: true },
    }

    // Someone else, or another key, cannot use the ticket.
    await expect(
      confirmAssistantDocumentUpload({ ...confirm, principalId: createId('principal') })
    ).rejects.toThrow(/expired/)
    await expect(
      confirmAssistantDocumentUpload({
        ...confirm,
        key: 'assistant-documents/other.pdf',
        principalId: uploader,
      })
    ).rejects.toThrow(/expired/)

    const staged = await confirmAssistantDocumentUpload({ ...confirm, principalId: uploader })
    // The browser said 10 bytes; storage knows better.
    expect(await rowOf(staged.id)).toMatchObject({
      storageKey: start.key,
      byteSize: pdf.byteLength,
      status: 'processing',
      createdById: uploader,
    })
    // The same upload cannot become a second document.
    await expect(
      confirmAssistantDocumentUpload({ ...confirm, principalId: uploader })
    ).rejects.toThrow(/already added/)
  })

  it('confirm refuses a stored object over the limit and removes it', async () => {
    storage.usable = true
    const uploader = await seedUploader()
    const start = await startAssistantDocumentUpload({
      fileName: 'big.pdf',
      mimeType: PDF,
      byteSize: 10,
      principalId: uploader,
    })
    if (start.mode !== 'presigned') throw new Error('expected a signed upload')
    objects.set(start.key, new Uint8Array(50 * 1024 * 1024 + 1))

    await expect(
      confirmAssistantDocumentUpload({
        key: start.key,
        ticket: start.ticket,
        fileName: 'big.pdf',
        mimeType: PDF,
        principalId: uploader,
        availability: { agent: true, copilot: true },
      })
    ).rejects.toThrow(/too large/)
    expect(objects.has(start.key)).toBe(false)
  })
})

describe.skipIf(!fixture.available)('rename, replace, delete, list', () => {
  async function readyDocument(text: string, title = 'Returns policy') {
    const staged = await createAssistantDocumentFromBytes({
      title,
      fileName: 'returns.pdf',
      mimeType: PDF,
      bytes: textPdf(text),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await ingestAssistantDocumentFile(staged.id, staged.fileVersion)
    return staged.id
  }

  it('replace keeps the id and title, keeps the old file serving, and swaps when the new one reads', async () => {
    const id = await readyDocument('Returns are accepted within thirty days.')
    await renameAssistantDocument(id, 'Returns and refunds policy')

    const replaced = await createAssistantDocumentFromBytes({
      fileName: 'returns-2027.pdf',
      mimeType: PDF,
      bytes: textPdf('Returns are accepted within sixty days.'),
      createdById: null,
      availability: { agent: true, copilot: true },
      replaceId: id,
    })
    expect(replaced).toMatchObject({ id, fileVersion: 2, status: 'ready' })
    expect(await rowOf(id)).toMatchObject({
      title: 'Returns and refunds policy',
      fileName: 'returns.pdf',
      pendingFileName: 'returns-2027.pdf',
      status: 'ready',
      content: 'Returns are accepted within thirty days.',
    })
    // The old file answers while the new one is read.
    expect(await chunksOf(id)).toEqual([{ content: 'Returns are accepted within thirty days.' }])
    expect(
      (await documentsKnowledgeSource.retrieve('thirty days', 'public', { topK: 5 })).map(
        (r) => r.id
      )
    ).toEqual([id])

    await ingestAssistantDocumentFile(id, 2)
    expect(await rowOf(id)).toMatchObject({
      fileName: 'returns-2027.pdf',
      pendingFileName: null,
      content: 'Returns are accepted within sixty days.',
    })
    expect(await chunksOf(id)).toEqual([{ content: 'Returns are accepted within sixty days.' }])
    // Searched by the word only the old text has: keyword search matches word by word.
    expect(await documentsKnowledgeSource.retrieve('thirty', 'public', { topK: 5 })).toEqual([])
    // Each file version queues its own embed job; the first one's key is spent.
    expect(await jobKeys('assistant-knowledge-embed', id)).toEqual([
      `document:${id}:v1`,
      `document:${id}:v2`,
    ])
    expect(await jobKeys('assistant-document-ingest', id)).toEqual([`${id}:v1`, `${id}:v2`])
  })

  it('a job for a replaced file writes nothing', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'old.pdf',
      mimeType: PDF,
      bytes: textPdf('Old wording.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await createAssistantDocumentFromBytes({
      fileName: 'new.pdf',
      mimeType: PDF,
      bytes: textPdf('New wording.'),
      createdById: null,
      availability: { agent: true, copilot: true },
      replaceId: staged.id,
    })

    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({ kind: 'skipped' })
    expect(await rowOf(staged.id)).toMatchObject({ status: 'processing', content: '' })
    expect(await ingestAssistantDocumentFile(staged.id, 2)).toMatchObject({ kind: 'ready' })
    expect((await rowOf(staged.id)).content).toBe('New wording.')
  })

  it('a job for a deleted document writes nothing, and delete drops its passages', async () => {
    const id = await readyDocument('Kept until deleted.')
    expect((await chunksOf(id)).length).toBe(1)
    await deleteAssistantDocument(id as AssistantDocumentId)
    expect(await chunksOf(id)).toEqual([])

    const staged = await createAssistantDocumentFromBytes({
      fileName: 'doomed.pdf',
      mimeType: PDF,
      bytes: textPdf('Never read.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await deleteAssistantDocument(staged.id)
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({ kind: 'skipped' })
    expect(await partsOf(staged.id)).toEqual([])
  })

  describe('availability', () => {
    const COPILOT = { agent: false, copilot: true }
    const BOTH = { agent: true, copilot: true }
    const refuse = () => {
      throw new Error('refused')
    }

    it('a new document stores the availability asked for, not the column default', async () => {
      const staged = await createAssistantDocumentFromBytes({
        fileName: 'team.pdf',
        mimeType: PDF,
        bytes: textPdf('Team only.'),
        createdById: null,
        availability: COPILOT,
      })
      expect(await rowOf(staged.id)).toMatchObject({
        availableToAgent: false,
        availableToCopilot: true,
      })
      const listed = (await listAssistantDocuments()).find((d) => d.id === staged.id)
      expect(listed?.availability).toEqual(COPILOT)
    })

    it('Replace file keeps the document’s own availability whatever the upload asks', async () => {
      const staged = await createAssistantDocumentFromBytes({
        fileName: 'team.pdf',
        mimeType: PDF,
        bytes: textPdf('Team only.'),
        createdById: null,
        availability: COPILOT,
      })
      const seen: unknown[] = []
      await createAssistantDocumentFromBytes({
        fileName: 'team-2.pdf',
        mimeType: PDF,
        bytes: textPdf('Team only, again.'),
        createdById: null,
        availability: BOTH,
        replaceId: staged.id,
        authorize: (current) => {
          seen.push(current)
        },
      })
      expect(seen).toEqual([COPILOT])
      expect(await rowOf(staged.id)).toMatchObject({
        fileVersion: 2,
        availableToAgent: false,
        availableToCopilot: true,
      })
    })

    it('a refused authorize changes nothing: replace, rename, availability, delete', async () => {
      const id = (await readyDocument(
        'Returns are accepted within thirty days.'
      )) as AssistantDocumentId
      await expect(
        createAssistantDocumentFromBytes({
          fileName: 'other.pdf',
          mimeType: PDF,
          bytes: textPdf('Other.'),
          createdById: null,
          availability: BOTH,
          replaceId: id,
          authorize: refuse,
        })
      ).rejects.toThrow('refused')
      await expect(renameAssistantDocument(id, 'New', refuse)).rejects.toThrow('refused')
      await expect(setAssistantDocumentAvailability(id, COPILOT, refuse)).rejects.toThrow('refused')
      await expect(deleteAssistantDocument(id, refuse)).rejects.toThrow('refused')
      expect(await rowOf(id)).toMatchObject({
        title: 'Returns policy',
        fileVersion: 1,
        status: 'ready',
        availableToAgent: true,
        availableToCopilot: true,
        deletedAt: null,
      })
      expect((await chunksOf(id)).length).toBeGreaterThan(0)
    })

    it('setAssistantDocumentAvailability writes the flags after authorize sees the current ones', async () => {
      const id = (await readyDocument(
        'Returns are accepted within thirty days.'
      )) as AssistantDocumentId
      const seen: unknown[] = []
      await setAssistantDocumentAvailability(id, COPILOT, (current) => {
        seen.push(current)
      })
      expect(seen).toEqual([BOTH])
      expect(await rowOf(id)).toMatchObject({ availableToAgent: false, availableToCopilot: true })
    })
  })

  it('replace and rename refuse a deleted document', async () => {
    const id = await readyDocument('Short lived.')
    await deleteAssistantDocument(id as AssistantDocumentId)
    await expect(renameAssistantDocument(id as AssistantDocumentId, 'New')).rejects.toThrow(
      /not found/
    )
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'x.pdf',
        mimeType: PDF,
        bytes: textPdf('x'),
        createdById: null,
        availability: { agent: true, copilot: true },
        replaceId: id as AssistantDocumentId,
      })
    ).rejects.toThrow(/not found/)
  })

  it('the list carries status, reason, size, type, dates and uploader, and reports a stuck row as failed', async () => {
    const uploader = await seedUploader()
    const ready = await createAssistantDocumentFromBytes({
      fileName: 'ready.pdf',
      mimeType: PDF,
      bytes: textPdf('Ready text.'),
      createdById: uploader,
      availability: { agent: true, copilot: true },
    })
    await ingestAssistantDocumentFile(ready.id, 1)
    const scan = await createAssistantDocumentFromBytes({
      fileName: 'scan.pdf',
      mimeType: PDF,
      bytes: scannedPdf(),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await ingestAssistantDocumentFile(scan.id, 1)
    const stuck = await createAssistantDocumentFromBytes({
      fileName: 'stuck.docx',
      mimeType: DOCX,
      bytes: textDocx('Never reached.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    // Its job gave up (the worker died on the last attempt).
    await testDb.execute(
      sql`UPDATE job_queue SET status = 'failed', locked_until = NULL, lease_token = NULL
          WHERE queue = 'assistant-document-ingest' AND dedupe_key = ${`${stuck.id}:v1`}`
    )
    // Waiting long behind a busy queue is not stuck.
    const queued = await createAssistantDocumentFromBytes({
      fileName: 'queued.pdf',
      mimeType: PDF,
      bytes: textPdf('Still in the queue.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    // Old, and its job row long since pruned.
    const orphan = await createAssistantDocumentFromBytes({
      fileName: 'orphan.pdf',
      mimeType: PDF,
      bytes: textPdf('Job row gone.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    const longAgo = new Date(Date.now() - KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS - 1000)
    await testDb
      .update(assistantDocuments)
      .set({ updatedAt: longAgo })
      .where(inArray(assistantDocuments.id, [queued.id, orphan.id]))
    await testDb.execute(
      sql`DELETE FROM job_queue WHERE queue = 'assistant-document-ingest' AND dedupe_key = ${`${orphan.id}:v1`}`
    )
    const fresh = await createAssistantDocumentFromBytes({
      fileName: 'fresh.pdf',
      mimeType: PDF,
      bytes: textPdf('Just uploaded.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })

    const list = await listAssistantDocuments()
    const byId = new Map(list.map((d) => [d.id, d]))
    expect(byId.get(ready.id)).toMatchObject({
      status: 'ready',
      failureReason: null,
      mimeType: PDF,
      byteSize: textPdf('Ready text.').byteLength,
      pageCount: 1,
      uploadedBy: { id: uploader, name: 'Una Uploader' },
    })
    expect(byId.get(ready.id)?.createdAt).toBeInstanceOf(Date)
    expect(byId.get(ready.id)?.updatedAt).toBeInstanceOf(Date)
    expect(byId.get(scan.id)).toMatchObject({ status: 'failed', failureReason: 'no_text' })
    expect(byId.get(stuck.id)).toMatchObject({ status: 'failed', failureReason: 'unreadable' })
    expect(byId.get(queued.id)).toMatchObject({ status: 'processing', failureReason: null })
    expect(byId.get(orphan.id)).toMatchObject({ status: 'failed', failureReason: 'unreadable' })
    expect(byId.get(fresh.id)).toMatchObject({ status: 'processing', uploadedBy: null })
  })
})

describe.skipIf(!fixture.available)(
  'Replace file keeps the working version until the new one reads',
  () => {
    const TEAM = { agent: false, copilot: true }
    const OLD_TEXT = 'Warranty claims are handled within ten days.'

    /** A ready document on a team-only file, its stored key (with storage on), and its id. */
    async function workingDocument(withStorage: boolean) {
      storage.usable = withStorage
      const staged = await createAssistantDocumentFromBytes({
        title: 'Warranty',
        fileName: 'warranty.pdf',
        mimeType: PDF,
        bytes: textPdf(OLD_TEXT),
        createdById: null,
        availability: TEAM,
      })
      expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
      return { id: staged.id, key: (await rowOf(staged.id)).storageKey }
    }

    function replaceWith(id: AssistantDocumentId, bytes: Uint8Array, fileName = 'warranty-v2.pdf') {
      return createAssistantDocumentFromBytes({
        fileName,
        mimeType: PDF,
        bytes,
        createdById: null,
        availability: { agent: true, copilot: true },
        replaceId: id,
      })
    }

    async function teamHits(query: string) {
      return (await documentsKnowledgeSource.retrieve(query, 'team', { topK: 5 })).map((r) => r.id)
    }

    async function listed(id: AssistantDocumentId) {
      return (await listAssistantDocuments()).find((d) => d.id === id)
    }

    it('a readable replacement swaps in: new text and passages, old object removed after', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      const staged = await replaceWith(id, textPdf('Warranty claims are handled within five days.'))
      expect(staged).toMatchObject({ id, fileVersion: 2, status: 'ready' })
      const pendingKey = (await rowOf(id)).pendingStorageKey
      expect(pendingKey).not.toBeNull()
      expect(pendingKey).not.toBe(oldKey)
      // Nothing is removed until the new file has been read.
      expect(objects.has(oldKey!)).toBe(true)
      expect(objects.has(pendingKey!)).toBe(true)
      expect(await listed(id)).toMatchObject({
        status: 'ready',
        fileName: 'warranty.pdf',
        replacementFileName: 'warranty-v2.pdf',
        replacementFailure: null,
      })
      expect(await teamHits('ten days')).toEqual([id])

      expect(await ingestAssistantDocumentFile(id, 2)).toMatchObject({ kind: 'ready' })
      expect(await rowOf(id)).toMatchObject({
        status: 'ready',
        fileName: 'warranty-v2.pdf',
        storageKey: pendingKey,
        pendingStorageKey: null,
        pendingFileName: null,
        content: 'Warranty claims are handled within five days.',
        availableToAgent: false,
        availableToCopilot: true,
      })
      expect(objects.has(oldKey!)).toBe(false)
      expect(objects.has(pendingKey!)).toBe(true)
      // The word only the old text has; "days" is in both versions.
      expect(await teamHits('ten')).toEqual([])
      expect(await teamHits('five days')).toEqual([id])
      expect(await listed(id)).toMatchObject({
        replacementFileName: null,
        replacementFailure: null,
      })
    })

    it('an unreadable replacement keeps the old file searchable and shows why', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      await replaceWith(id, scannedPdf(), 'warranty-scan.pdf')
      const pendingKey = (await rowOf(id)).pendingStorageKey

      expect(await ingestAssistantDocumentFile(id, 2)).toEqual({
        kind: 'failed',
        reason: 'no_text',
      })
      expect(await rowOf(id)).toMatchObject({
        status: 'ready',
        failureReason: null,
        replacementFailureReason: 'no_text',
        fileName: 'warranty.pdf',
        storageKey: oldKey,
        pendingStorageKey: null,
        pendingFileName: null,
        content: OLD_TEXT,
        availableToAgent: false,
        availableToCopilot: true,
      })
      expect(await chunksOf(id)).toEqual([{ content: OLD_TEXT }])
      expect(await teamHits('ten days')).toEqual([id])
      // Still off the Agent, as before the replace.
      expect(
        (await documentsKnowledgeSource.retrieve('ten days', 'public', { topK: 5 })).map(
          (r) => r.id
        )
      ).toEqual([])
      // The new file is discarded, the old one kept.
      expect(objects.has(pendingKey!)).toBe(false)
      expect(objects.has(oldKey!)).toBe(true)
      expect(await listed(id)).toMatchObject({
        status: 'ready',
        failureReason: null,
        replacementFileName: null,
        replacementFailure: 'no_text',
      })
    })

    it('a password-protected replacement without storage fails the same way and drops its parts', async () => {
      const { id } = await workingDocument(false)
      await replaceWith(
        id,
        textPdf('Secret.', 'encrypt=aes-256,user-password=open,owner-password=own')
      )
      expect(await partsOf(id)).toEqual([{ part: 0 }])
      expect(await ingestAssistantDocumentFile(id, 2)).toEqual({
        kind: 'failed',
        reason: 'password_protected',
      })
      expect(await partsOf(id)).toEqual([])
      expect(await chunksOf(id)).toEqual([{ content: OLD_TEXT }])
      expect(await listed(id)).toMatchObject({
        status: 'ready',
        replacementFailure: 'password_protected',
      })
    })

    it('replacing again after a failure clears it and swaps in, without storage too', async () => {
      const { id } = await workingDocument(false)
      await replaceWith(id, scannedPdf())
      await ingestAssistantDocumentFile(id, 2)
      expect((await listed(id))?.replacementFailure).toBe('no_text')

      const retry = await replaceWith(id, textPdf('Claims within seven days.'), 'warranty-v3.pdf')
      expect(retry.fileVersion).toBe(3)
      expect(await listed(id)).toMatchObject({
        replacementFailure: null,
        replacementFileName: 'warranty-v3.pdf',
      })
      expect(await ingestAssistantDocumentFile(id, 3)).toMatchObject({ kind: 'ready' })
      expect(await chunksOf(id)).toEqual([{ content: 'Claims within seven days.' }])
      expect(await partsOf(id)).toEqual([])
      expect(await listed(id)).toMatchObject({
        fileName: 'warranty-v3.pdf',
        replacementFailure: null,
        replacementFileName: null,
      })
    })

    it('dismissing a failure clears it and changes nothing else', async () => {
      const { id } = await workingDocument(false)
      await replaceWith(id, scannedPdf())
      await ingestAssistantDocumentFile(id, 2)
      const seen: unknown[] = []
      await dismissAssistantDocumentReplacement(id, (current) => {
        seen.push(current)
      })
      expect(seen).toEqual([TEAM])
      expect(await rowOf(id)).toMatchObject({
        replacementFailureReason: null,
        content: OLD_TEXT,
        status: 'ready',
      })
      await expect(
        dismissAssistantDocumentReplacement(id, () => {
          throw new Error('refused')
        })
      ).rejects.toThrow('refused')
    })

    it('dismiss leaves a replacement still being read alone', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      await replaceWith(id, scannedPdf())
      await ingestAssistantDocumentFile(id, 2)
      // Another admin replaces it again before the failure is dismissed.
      await replaceWith(id, textPdf('Claims within three days.'), 'warranty-v3.pdf')
      const waitingKey = (await rowOf(id)).pendingStorageKey

      await dismissAssistantDocumentReplacement(id)
      expect(await rowOf(id)).toMatchObject({
        pendingFileName: 'warranty-v3.pdf',
        pendingStorageKey: waitingKey,
        fileVersion: 3,
        replacementFailureReason: null,
      })
      expect(objects.has(waitingKey!)).toBe(true)
      expect(await ingestAssistantDocumentFile(id, 3)).toMatchObject({ kind: 'ready' })
      expect(objects.has(oldKey!)).toBe(false)
    })

    it('a replacement whose job gave up reads as failed; dismissing it discards the waiting file', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      await replaceWith(id, textPdf('Never read.'))
      const pendingKey = (await rowOf(id)).pendingStorageKey
      await testDb.execute(
        sql`UPDATE job_queue SET status = 'failed', locked_until = NULL, lease_token = NULL
          WHERE queue = 'assistant-document-ingest' AND dedupe_key = ${`${id}:v2`}`
      )
      expect(await listed(id)).toMatchObject({
        status: 'ready',
        replacementFileName: null,
        replacementFailure: 'unreadable',
      })

      await dismissAssistantDocumentReplacement(id)
      expect(await rowOf(id)).toMatchObject({
        pendingFileName: null,
        pendingStorageKey: null,
        replacementFailureReason: null,
        storageKey: oldKey,
      })
      expect(objects.has(pendingKey!)).toBe(false)
      expect(objects.has(oldKey!)).toBe(true)
      // A late job for the dismissed file writes nothing.
      expect(await ingestAssistantDocumentFile(id, 2)).toEqual({ kind: 'skipped' })
      expect(await listed(id)).toMatchObject({
        replacementFailure: null,
        replacementFileName: null,
      })
    })

    it('a replacement job that ran out of attempts records the failure, not a failed document', async () => {
      const { id } = await workingDocument(true)
      await replaceWith(id, textPdf('Storage fails.'))
      mockGetS3Object.mockRejectedValueOnce(new Error('storage down'))
      await runDocumentIngestJob(claimed({ documentId: id, fileVersion: 2 }, 3))
      expect(await rowOf(id)).toMatchObject({
        status: 'ready',
        replacementFailureReason: 'unreadable',
        content: OLD_TEXT,
      })
    })

    it('replacing over a waiting replacement discards only the earlier waiting file', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      await replaceWith(id, textPdf('First replacement.'), 'first.pdf')
      const firstKey = (await rowOf(id)).pendingStorageKey
      await replaceWith(id, textPdf('Second replacement.'), 'second.pdf')
      const secondKey = (await rowOf(id)).pendingStorageKey

      expect(objects.has(firstKey!)).toBe(false)
      expect(objects.has(secondKey!)).toBe(true)
      expect(objects.has(oldKey!)).toBe(true)
      expect(await teamHits('ten days')).toEqual([id])

      expect(await ingestAssistantDocumentFile(id, 2)).toEqual({ kind: 'skipped' })
      expect(await ingestAssistantDocumentFile(id, 3)).toMatchObject({ kind: 'ready' })
      expect(await rowOf(id)).toMatchObject({ fileName: 'second.pdf', storageKey: secondKey })
      expect(objects.has(oldKey!)).toBe(false)
    })

    it('a delete while a replacement waits removes both files, the passages and the parts', async () => {
      const { id, key: oldKey } = await workingDocument(true)
      await replaceWith(id, textPdf('Never swapped in.'))
      const pendingKey = (await rowOf(id)).pendingStorageKey
      expect(pendingKey).not.toBeNull()
      expect(objects.has(oldKey!)).toBe(true)
      expect(objects.has(pendingKey!)).toBe(true)

      await deleteAssistantDocument(id)
      expect(objects.has(oldKey!)).toBe(false)
      expect(objects.has(pendingKey!)).toBe(false)
      expect(await chunksOf(id)).toEqual([])
      expect(await teamHits('ten days')).toEqual([])
      // The late job neither resurrects the document nor writes passages.
      expect(await ingestAssistantDocumentFile(id, 2)).toEqual({ kind: 'skipped' })
      expect(await chunksOf(id)).toEqual([])
      expect((await rowOf(id)).deletedAt).not.toBeNull()

      // Without storage, the waiting parts go too.
      const local = await workingDocument(false)
      await replaceWith(local.id, textPdf('Parts only.'))
      expect(await partsOf(local.id)).toEqual([{ part: 0 }])
      await deleteAssistantDocument(local.id)
      expect(await partsOf(local.id)).toEqual([])
    })

    it('the sweep keeps the parts of a replacement still waiting, however old', async () => {
      const { id } = await workingDocument(false)
      await replaceWith(id, textPdf('Waiting a while.'))
      expect(await rowOf(id)).toMatchObject({ status: 'ready', pendingFileName: 'warranty-v2.pdf' })
      await testDb
        .update(assistantDocumentUploadParts)
        .set({ createdAt: new Date(Date.now() - STALE_UPLOAD_PARTS_MS - 60_000) })
        .where(eq(assistantDocumentUploadParts.documentId, id))
      expect(await hasStaleUploads()).toBe(false)
      expect(await sweepStaleUploads()).toEqual({ objects: 0, parts: 0 })
      expect(await partsOf(id)).toEqual([{ part: 0 }])
    })

    it('a document that never read replaces in place, as before', async () => {
      storage.usable = true
      const scan = await createAssistantDocumentFromBytes({
        fileName: 'scan.pdf',
        mimeType: PDF,
        bytes: scannedPdf(),
        createdById: null,
        availability: TEAM,
      })
      await ingestAssistantDocumentFile(scan.id, 1)
      const oldKey = (await rowOf(scan.id)).storageKey
      expect(await replaceWith(scan.id, textPdf('Readable now.'))).toMatchObject({
        status: 'processing',
      })
      expect(await rowOf(scan.id)).toMatchObject({
        status: 'processing',
        failureReason: null,
        pendingFileName: null,
        fileName: 'warranty-v2.pdf',
      })
      expect(objects.has(oldKey!)).toBe(false)
      expect(await ingestAssistantDocumentFile(scan.id, 2)).toMatchObject({ kind: 'ready' })
    })
  }
)

describe.skipIf(!fixture.available)('crafted files, signed uploads and leftovers', () => {
  async function signedUpload(uploader: PrincipalId, replaceId?: AssistantDocumentId) {
    const start = await startAssistantDocumentUpload({
      fileName: 'manual.pdf',
      mimeType: PDF,
      byteSize: 10,
      principalId: uploader,
      replaceId,
    })
    if (start.mode !== 'presigned') throw new Error('expected a signed upload')
    objects.set(start.key, textPdf('Signed upload text.'))
    return {
      key: start.key,
      ticket: start.ticket,
      fileName: 'manual.pdf',
      mimeType: PDF,
      principalId: uploader,
      availability: { agent: true, copilot: true },
      replaceId,
    }
  }

  it('a PDF that takes longer than the read budget fails as unreadable', async () => {
    // A readable file; only the deadline the worker is handed has passed.
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'slow.pdf',
      mimeType: PDF,
      bytes: textPdf('Long text. '.repeat(50)),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    pdfRead.deadlineAt = Date.now() - 1
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toEqual({
      kind: 'failed',
      reason: 'unreadable',
    })
  })

  it('a PDF reader that cannot start is retried, and leaves the document processing', async () => {
    const staged = await createAssistantDocumentFromBytes({
      fileName: 'later.pdf',
      mimeType: PDF,
      bytes: textPdf('Read on the next attempt.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    pdfRead.workerUrl = new URL('file:///nonexistent/quackback-preview-worker.mjs')
    await expect(ingestAssistantDocumentFile(staged.id, 1)).rejects.toBeInstanceOf(
      PreviewDependencyError
    )
    expect(await rowOf(staged.id)).toMatchObject({ status: 'processing', failureReason: null })

    pdfRead.workerUrl = undefined
    expect(await ingestAssistantDocumentFile(staged.id, 1)).toMatchObject({ kind: 'ready' })
    expect(await rowOf(staged.id)).toMatchObject({ content: 'Read on the next attempt.' })
  })

  it('a confirm that passes the early check after another claimed the key makes no document', async () => {
    storage.usable = true
    const confirm = await signedUpload(await seedUploader())
    const first = await confirmAssistantDocumentUpload(confirm)

    // The racing confirm read the pending row before the first one committed;
    // its own transaction then finds the key claimed.
    await expect(
      stageAssistantDocument({
        fileName: 'manual.pdf',
        mimeType: PDF,
        byteSize: 10,
        storageKey: confirm.key,
        bytes: null,
        createdById: null,
        availability: { agent: true, copilot: true },
        claimPendingKey: confirm.key,
      })
    ).rejects.toThrow(/already added/)
    expect(
      await testDb
        .select({ id: assistantDocuments.id })
        .from(assistantDocuments)
        .where(eq(assistantDocuments.storageKey, confirm.key))
    ).toEqual([{ id: first.id }])
  })

  it('two documents can never share one stored file', async () => {
    const row = {
      title: 'Twin',
      fileName: 'twin.pdf',
      mimeType: PDF,
      content: '',
      storageKey: 'assistant-documents/test/twin.pdf',
    }
    await testDb.insert(assistantDocuments).values(row)
    await expect(testDb.insert(assistantDocuments).values(row)).rejects.toThrow()
  })

  it('a ticket signed in one workspace does not confirm in another', async () => {
    storage.usable = true
    const confirm = await signedUpload(await seedUploader())
    storage.workspace = 'two'
    await expect(confirmAssistantDocumentUpload(confirm)).rejects.toThrow(/expired/)
  })

  it('a confirm whose replace target is gone removes the uploaded object', async () => {
    storage.usable = true
    const uploader = await seedUploader()
    const target = await createAssistantDocumentFromBytes({
      fileName: 'target.pdf',
      mimeType: PDF,
      bytes: textPdf('Target.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    const confirm = await signedUpload(uploader, target.id)
    await deleteAssistantDocument(target.id)

    await expect(confirmAssistantDocumentUpload(confirm)).rejects.toThrow(/not found/)
    expect(objects.has(confirm.key)).toBe(false)
    expect(
      await testDb
        .select()
        .from(assistantDocumentPendingUploads)
        .where(eq(assistantDocumentPendingUploads.storageKey, confirm.key))
    ).toEqual([])
  })

  it('a signed Replace file on a working document waits beside it, once, and swaps in', async () => {
    storage.usable = true
    const uploader = await seedUploader()
    const working = await createAssistantDocumentFromBytes({
      fileName: 'working.pdf',
      mimeType: PDF,
      bytes: textPdf('Working text.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    await ingestAssistantDocumentFile(working.id, 1)
    const liveKey = (await rowOf(working.id)).storageKey
    const confirm = await signedUpload(uploader, working.id)

    expect(await confirmAssistantDocumentUpload(confirm)).toMatchObject({
      id: working.id,
      status: 'ready',
      fileVersion: 2,
    })
    expect(await rowOf(working.id)).toMatchObject({
      storageKey: liveKey,
      pendingStorageKey: confirm.key,
      content: 'Working text.',
    })
    // The key is claimed, so the sweep never takes the waiting file, however old.
    await testDb
      .update(assistantDocumentUploadParts)
      .set({ createdAt: new Date(Date.now() - STALE_UPLOAD_PARTS_MS - 60_000) })
    expect(await sweepStaleUploads(new Date(Date.now() + STALE_PENDING_UPLOAD_MS * 2))).toEqual({
      objects: 0,
      parts: 0,
    })
    expect(objects.has(confirm.key)).toBe(true)
    // A second confirm of the same upload is refused and removes nothing.
    await expect(confirmAssistantDocumentUpload(confirm)).rejects.toMatchObject({
      statusCode: 409,
    })
    expect(objects.has(confirm.key)).toBe(true)
    expect(objects.has(liveKey!)).toBe(true)

    expect(await ingestAssistantDocumentFile(working.id, 2)).toMatchObject({ kind: 'ready' })
    expect(await rowOf(working.id)).toMatchObject({
      storageKey: confirm.key,
      pendingStorageKey: null,
      content: 'Signed upload text.',
    })
    expect(objects.has(liveKey!)).toBe(false)
  })

  it('a direct upload refused after storing its file removes the object', async () => {
    storage.usable = true
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'orphan.pdf',
        mimeType: PDF,
        bytes: textPdf('Orphan.'),
        createdById: null,
        availability: { agent: true, copilot: true },
        replaceId: createId('assistant_document'),
      })
    ).rejects.toThrow(/not found/)
    expect(objects.size).toBe(0)
  })

  it('a malformed document id is not found, not a server error', async () => {
    await expect(
      createAssistantDocumentFromBytes({
        fileName: 'x.pdf',
        mimeType: PDF,
        bytes: textPdf('x'),
        createdById: null,
        availability: { agent: true, copilot: true },
        replaceId: 'not-an-id' as AssistantDocumentId,
      })
    ).rejects.toThrow(/not found/)
    await expect(renameAssistantDocument('nope' as AssistantDocumentId, 'x')).rejects.toThrow(
      /not found/
    )
  })

  it('the sweep removes uploads never confirmed and parts no document waits for', async () => {
    storage.usable = true
    const uploader = await seedUploader()
    const abandoned = await signedUpload(uploader)
    const recent = await signedUpload(uploader)
    const longAgo = new Date(Date.now() - STALE_PENDING_UPLOAD_MS - 60_000)
    await testDb
      .update(assistantDocumentPendingUploads)
      .set({ createdAt: longAgo })
      .where(eq(assistantDocumentPendingUploads.storageKey, abandoned.key))

    storage.usable = false
    const waiting = await createAssistantDocumentFromBytes({
      fileName: 'waiting.pdf',
      mimeType: PDF,
      bytes: textPdf('Waiting.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    const read = await createAssistantDocumentFromBytes({
      fileName: 'read.pdf',
      mimeType: PDF,
      bytes: textPdf('Read.'),
      createdById: null,
      availability: { agent: true, copilot: true },
    })
    // A dead worker marked it ready but left its parts.
    await testDb
      .update(assistantDocuments)
      .set({ status: 'ready' })
      .where(eq(assistantDocuments.id, read.id))
    await testDb
      .update(assistantDocumentUploadParts)
      .set({ createdAt: new Date(Date.now() - STALE_UPLOAD_PARTS_MS - 60_000) })
      .where(inArray(assistantDocumentUploadParts.documentId, [waiting.id, read.id]))

    expect(await hasStaleUploads()).toBe(true)
    expect(await sweepStaleUploads()).toEqual({ objects: 1, parts: 1 })

    expect(objects.has(abandoned.key)).toBe(false)
    expect(objects.has(recent.key)).toBe(true)
    expect(await partsOf(read.id)).toEqual([])
    expect(await partsOf(waiting.id)).toEqual([{ part: 0 }])
    expect(await hasStaleUploads()).toBe(false)
  })
})
