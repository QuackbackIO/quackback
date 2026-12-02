/**
 * The `assistant-document-ingest` job: read one uploaded file into text and
 * passages.
 *
 * Loads the file (object storage, or the upload parts written when storage
 * is not configured), checks it is what it claims to be, extracts its text
 * (`./pdf-text`, `lib/server/content/docx-text`), then in one transaction
 * stores the text, writes the passages (`./knowledge-chunks.service`), queues
 * their embedding and sets the document `ready`. A file that cannot be read
 * sets it `failed` with a reason code the settings page shows in words:
 * no text layer (a scan), a password, too large, not really a PDF or Word
 * file. Those are answers, not errors, so they are not retried.
 *
 * Every write is fenced on the document's `file_version`: a job queued for a
 * file that has since been replaced, or a document deleted meanwhile, writes
 * nothing.
 *
 * Memory: the file is held once, and a PDF is read only up to the stored
 * text ceiling (see `readPdf`). Measured on a 50 MB PDF the whole read peaks
 * at about 250 MB of process memory and takes under a second; the queue runs
 * one file at a time per process for that reason.
 */
import {
  db,
  assistantDocuments,
  assistantDocumentUploadParts,
  and,
  asc,
  eq,
  isNull,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { isValidTypeId, type AssistantDocumentId } from '@quackback/ids'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { getS3Object } from '@/lib/server/storage/s3'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { readDocx } from '@/lib/server/content/docx-text'
import { logger } from '@/lib/server/logger'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  PDF_MIME_TYPE,
  sniffDocumentType,
  type KnowledgeDocumentFailureReason,
} from '@/lib/shared/assistant/knowledge-documents'
import { PdfReadTimeout, readPdf } from './pdf-text'
import { enqueueKnowledgeEmbed, writeKnowledgeChunks } from './knowledge-chunks.service'

const log = logger.child({ component: 'assistant-document-ingest' })

/**
 * Stored-text ceiling. Retrieval reads passages, not the whole row; this
 * bounds a pathological file (a 50 MB PDF of nothing but text is about 150
 * million characters) and the memory spent reading it. About 1,000 pages.
 */
export const ASSISTANT_DOCUMENT_MAX_CONTENT_CHARS = 2_000_000

export type IngestOutcome =
  | { kind: 'ready'; chars: number; chunks: number }
  | { kind: 'failed'; reason: KnowledgeDocumentFailureReason }
  | { kind: 'skipped' }

interface IngestRow {
  id: AssistantDocumentId
  title: string
  mimeType: string
  storageKey: string | null
  byteSize: number | null
  fileVersion: number
}

/** Read a stream into one buffer, or null once it passes `maxBytes`. */
async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<Uint8Array | null> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * The file's bytes: `'too_large'` past the limit, null when they are not
 * there (an upload that never finished). Upload parts are read one at a
 * time into a single buffer, so the file is held once.
 */
async function loadFile(row: IngestRow): Promise<Uint8Array | 'too_large' | null> {
  if (row.storageKey) {
    const object = await getS3Object(row.storageKey)
    const bytes = await readStreamWithLimit(object.body, KNOWLEDGE_DOCUMENT_MAX_BYTES)
    return bytes ?? 'too_large'
  }

  const parts = await db
    .select({ part: assistantDocumentUploadParts.part })
    .from(assistantDocumentUploadParts)
    .where(
      and(
        eq(assistantDocumentUploadParts.documentId, row.id),
        eq(assistantDocumentUploadParts.fileVersion, row.fileVersion)
      )
    )
    .orderBy(asc(assistantDocumentUploadParts.part))
  if (parts.length === 0 || row.byteSize === null) return null
  if (row.byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) return 'too_large'

  const out = new Uint8Array(row.byteSize)
  let offset = 0
  for (const { part } of parts) {
    const [piece] = await db
      .select({ bytes: assistantDocumentUploadParts.bytes })
      .from(assistantDocumentUploadParts)
      .where(
        and(
          eq(assistantDocumentUploadParts.documentId, row.id),
          eq(assistantDocumentUploadParts.fileVersion, row.fileVersion),
          eq(assistantDocumentUploadParts.part, part)
        )
      )
    if (!piece || offset + piece.bytes.byteLength > out.byteLength) return null
    out.set(piece.bytes, offset)
    offset += piece.bytes.byteLength
  }
  return offset === out.byteLength ? out : null
}

/** The file's text, or why it has none. */
function extractText(
  mimeType: string,
  bytes: Uint8Array
): { text: string; pageCount: number | null } | { failed: KnowledgeDocumentFailureReason } {
  if (sniffDocumentType(bytes) !== mimeType) return { failed: 'unsupported_type' }
  if (mimeType === PDF_MIME_TYPE) {
    let pdf: ReturnType<typeof readPdf>
    try {
      pdf = readPdf(bytes, { maxChars: ASSISTANT_DOCUMENT_MAX_CONTENT_CHARS })
    } catch (err) {
      // A file that takes longer than the budget to read is not worth more of
      // the worker; an honest one reads in well under a second.
      if (err instanceof PdfReadTimeout) return { failed: 'unreadable' }
      throw err
    }
    if (pdf.encrypted) return { failed: 'password_protected' }
    if (!pdf.text) return { failed: 'no_text' }
    return { text: pdf.text, pageCount: pdf.pageCount }
  }
  const docx = readDocx(bytes)
  if (!docx.readable) return { failed: 'unreadable' }
  if (!docx.text) return { failed: 'no_text' }
  return { text: docx.text, pageCount: null }
}

/** The row of the document at this file version, locked; null when it moved on or was deleted. */
async function lockCurrent(tx: Transaction, id: AssistantDocumentId, fileVersion: number) {
  const [row] = await tx
    .select({ id: assistantDocuments.id })
    .from(assistantDocuments)
    .where(
      and(
        eq(assistantDocuments.id, id),
        eq(assistantDocuments.fileVersion, fileVersion),
        eq(assistantDocuments.status, 'processing'),
        isNull(assistantDocuments.deletedAt)
      )
    )
    .for('update')
  return row ?? null
}

/** Mark this file version failed and drop its waiting parts. */
export async function failDocumentIngest(
  id: AssistantDocumentId,
  fileVersion: number,
  reason: KnowledgeDocumentFailureReason
): Promise<IngestOutcome> {
  const written = await db.transaction(async (tx) => {
    if (!(await lockCurrent(tx, id, fileVersion))) return false
    await tx
      .update(assistantDocuments)
      .set({ status: 'failed', failureReason: reason, updatedAt: new Date() })
      .where(eq(assistantDocuments.id, id))
    await tx
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, id))
    return true
  })
  if (!written) return { kind: 'skipped' }
  log.info({ assistant_document_id: id, file_version: fileVersion, reason }, 'document not read')
  return { kind: 'failed', reason }
}

/**
 * Embed the whole document. Best-effort: a failure is logged and only costs
 * the fallback a passage with no embedding yet ranks on.
 */
async function embedWholeDocument(
  id: AssistantDocumentId,
  fileVersion: number,
  title: string,
  content: string
) {
  try {
    const embedding = await generateEmbedding(`${title}\n\n${content}`, {
      pipelineStep: 'assistant_document_embedding',
    })
    if (!embedding) return
    await db
      .update(assistantDocuments)
      .set({
        embedding: sql<number[]>`${`[${embedding.join(',')}]`}::vector`,
        embeddingModel: getEmbeddingModel() ?? 'unknown',
        embeddingUpdatedAt: new Date(),
      })
      // A file replaced meanwhile keeps its own (empty) embedding.
      .where(and(eq(assistantDocuments.id, id), eq(assistantDocuments.fileVersion, fileVersion)))
  } catch (err) {
    log.error({ err, assistant_document_id: id }, 'assistant document embedding failed')
  }
}

/**
 * Read one version of a document's file into text and passages. Returns what
 * happened; throws only on a fault worth retrying (storage or database
 * unreachable).
 */
export async function ingestAssistantDocumentFile(
  id: AssistantDocumentId,
  fileVersion: number
): Promise<IngestOutcome> {
  const [row] = await db
    .select({
      id: assistantDocuments.id,
      title: assistantDocuments.title,
      mimeType: assistantDocuments.mimeType,
      storageKey: assistantDocuments.storageKey,
      byteSize: assistantDocuments.byteSize,
      fileVersion: assistantDocuments.fileVersion,
      status: assistantDocuments.status,
    })
    .from(assistantDocuments)
    .where(and(eq(assistantDocuments.id, id), isNull(assistantDocuments.deletedAt)))
  if (!row || row.fileVersion !== fileVersion || row.status !== 'processing') {
    return { kind: 'skipped' }
  }

  const file = await loadFile(row)
  if (file === null) return failDocumentIngest(id, fileVersion, 'upload_incomplete')
  if (file === 'too_large') return failDocumentIngest(id, fileVersion, 'too_large')

  const extracted = extractText(row.mimeType, file)
  if ('failed' in extracted) return failDocumentIngest(id, fileVersion, extracted.failed)
  const content = extracted.text.slice(0, ASSISTANT_DOCUMENT_MAX_CONTENT_CHARS)

  const chunks = await db.transaction(async (tx) => {
    if (!(await lockCurrent(tx, id, fileVersion))) return null
    await tx
      .update(assistantDocuments)
      .set({
        content,
        status: 'ready',
        failureReason: null,
        pageCount: extracted.pageCount,
        updatedAt: new Date(),
      })
      .where(eq(assistantDocuments.id, id))
    const parent = { kind: 'document', id } as const
    const written = await writeKnowledgeChunks(tx, parent, content)
    await enqueueKnowledgeEmbed(tx, parent, `v${fileVersion}`)
    await tx
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, id))
    return written
  })
  if (chunks === null) return { kind: 'skipped' }

  await embedWholeDocument(id, fileVersion, row.title, content)
  log.info(
    {
      assistant_document_id: id,
      file_version: fileVersion,
      bytes: file.byteLength,
      chars: content.length,
      truncated: extracted.text.length > content.length,
      chunks,
    },
    'assistant document read'
  )
  return { kind: 'ready', chars: content.length, chunks }
}

/**
 * The job handler. A fault on the last attempt marks the document failed
 * rather than leaving it `processing`; the settings list also reports a
 * long-stuck `processing` row as failed, for a worker killed mid-read.
 */
export const runDocumentIngestJob: JobHandler = async (job) => {
  const { documentId, fileVersion } = job.payload as {
    documentId?: unknown
    fileVersion?: unknown
  }
  if (
    typeof documentId !== 'string' ||
    !isValidTypeId(documentId, 'assistant_document') ||
    typeof fileVersion !== 'number'
  ) {
    log.warn({ payload: job.payload }, 'assistant document ingest job has no valid document')
    return
  }
  const id = documentId as AssistantDocumentId
  try {
    await ingestAssistantDocumentFile(id, fileVersion)
  } catch (err) {
    if (job.attempts < job.maxAttempts) throw err
    log.error({ err, assistant_document_id: id }, 'assistant document ingest gave up')
    await failDocumentIngest(id, fileVersion, 'unreadable')
  }
}
