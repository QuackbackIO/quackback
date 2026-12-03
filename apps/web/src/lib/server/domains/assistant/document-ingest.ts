/**
 * The `assistant-document-ingest` job: read one uploaded file into text and
 * passages.
 *
 * Loads the file (object storage, or the upload parts written when storage
 * is not configured), checks it is what it claims to be, extracts its text
 * (a PDF with mupdf on the preview worker thread, `files/preview/sandbox`;
 * a Word file with `lib/server/content/docx-text`), then in one transaction
 * stores the text, writes the passages (`./knowledge-chunks.service`), queues
 * their embedding and sets the document `ready`. A file that cannot be read
 * sets it `failed` with a reason code the settings page shows in words:
 * no text layer (a scan), a password, too large, not really a PDF or Word
 * file. Those are answers, not errors, so they are not retried.
 *
 * Replace file on a working document leaves its current file serving and
 * queues the new one as a waiting replacement (`pending_*` columns). The job
 * reads that file; when it reads, one transaction swaps it in (file, text,
 * passages) and the old stored file is removed after the commit. When it
 * cannot be read, the document keeps its current file and passages, records
 * why in `replacement_failure_reason`, and the new file is discarded.
 *
 * Every write is fenced on the document's `file_version`: a job queued for a
 * file that has since been replaced, or a document deleted meanwhile, writes
 * nothing.
 *
 * Memory: the file is held once (a PDF's bytes move to the worker rather
 * than being copied), and a PDF is read only up to the stored text ceiling.
 * The worker's JavaScript heap is capped and it is terminated at the read
 * budget; the queue runs one file at a time per process.
 */
import {
  db,
  assistantDocuments,
  assistantDocumentUploadParts,
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  or,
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
import { readPdfTextInWorker } from '@/lib/server/domains/files/preview/sandbox'
import type { PdfText } from '@/lib/server/domains/files/preview/pdf'
import { PreviewDependencyError } from '@/lib/server/domains/files/preview/result'
import { enqueueKnowledgeEmbed, writeKnowledgeChunks } from './knowledge-chunks.service'
import { NO_PENDING_REPLACEMENT, removeStoredObject } from './document.service'

const log = logger.child({ component: 'assistant-document-ingest' })

/**
 * How long one PDF may take to read, worker start-up included. An honest
 * file reads in a few seconds at most; the job's lease is far longer.
 */
export const PDF_READ_BUDGET_MS = 30_000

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

/** The file one job reads: the document's own, or the replacement waiting. */
interface IngestRow {
  id: AssistantDocumentId
  title: string
  mimeType: string
  storageKey: string | null
  byteSize: number | null
  fileVersion: number
}

/** Whether a document's row waits on this file version: its first read, or a replacement. */
function readingThisVersion(fileVersion: number) {
  const d = assistantDocuments
  return and(
    eq(d.fileVersion, fileVersion),
    isNull(d.deletedAt),
    or(eq(d.status, 'processing'), and(eq(d.status, 'ready'), isNotNull(d.pendingFileName)))
  )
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

type Extracted =
  { text: string; pageCount: number | null } | { failed: KnowledgeDocumentFailureReason }

/**
 * A PDF's text, read on the preview worker thread: mupdf parses the file
 * there, under {@link PDF_READ_BUDGET_MS} and a capped heap, and the worker
 * is terminated when the budget runs out, so a crafted file never holds this
 * process. A worker that cannot start is a deployment fault and throws (the
 * queue retries); anything the file causes is an answer.
 */
async function extractPdf(bytes: Uint8Array): Promise<Extracted> {
  let pdf: PdfText
  try {
    pdf = await readPdfTextInWorker({
      bytes,
      maxChars: ASSISTANT_DOCUMENT_MAX_CONTENT_CHARS,
      deadlineAt: Date.now() + PDF_READ_BUDGET_MS,
    })
  } catch (err) {
    if (err instanceof PreviewDependencyError) throw err
    // Out of time, a parser that gave up, or a worker that died on the file.
    log.info(
      { reason: err instanceof Error ? err.name : 'Error' },
      'assistant document PDF not readable'
    )
    return { failed: 'unreadable' }
  }
  if (pdf.encrypted) return { failed: 'password_protected' }
  if (!pdf.text) return { failed: 'no_text' }
  return { text: pdf.text, pageCount: pdf.pageCount }
}

/** The file's text, or why it has none. */
async function extractText(mimeType: string, bytes: Uint8Array): Promise<Extracted> {
  if (sniffDocumentType(bytes) !== mimeType) return { failed: 'unsupported_type' }
  if (mimeType === PDF_MIME_TYPE) return extractPdf(bytes)
  const docx = readDocx(bytes)
  if (!docx.readable) return { failed: 'unreadable' }
  if (!docx.text) return { failed: 'no_text' }
  return { text: docx.text, pageCount: null }
}

/**
 * The row of the document waiting on this file version, locked, with its
 * stored keys as they are now; null when it moved on or was deleted.
 */
async function lockCurrent(tx: Transaction, id: AssistantDocumentId, fileVersion: number) {
  const [row] = await tx
    .select({
      status: assistantDocuments.status,
      storageKey: assistantDocuments.storageKey,
      pendingFileName: assistantDocuments.pendingFileName,
      pendingMimeType: assistantDocuments.pendingMimeType,
      pendingStorageKey: assistantDocuments.pendingStorageKey,
      pendingByteSize: assistantDocuments.pendingByteSize,
    })
    .from(assistantDocuments)
    .where(and(eq(assistantDocuments.id, id), readingThisVersion(fileVersion)))
    .for('update')
  if (!row) return null
  return { ...row, replacing: row.status === 'ready' && row.pendingFileName !== null }
}

/**
 * Record that this file version could not be read and drop its waiting
 * parts. A first read marks the document failed. A replacement leaves the
 * document on its current file and passages, records the reason beside it,
 * and its own stored file is removed after the commit.
 */
export async function failDocumentIngest(
  id: AssistantDocumentId,
  fileVersion: number,
  reason: KnowledgeDocumentFailureReason
): Promise<IngestOutcome> {
  const result = await db.transaction(async (tx) => {
    const current = await lockCurrent(tx, id, fileVersion)
    if (!current) return null
    await tx
      .update(assistantDocuments)
      .set(
        current.replacing
          ? { ...NO_PENDING_REPLACEMENT, replacementFailureReason: reason, updatedAt: new Date() }
          : { status: 'failed', failureReason: reason, updatedAt: new Date() }
      )
      .where(eq(assistantDocuments.id, id))
    await tx
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, id))
    return current
  })
  if (!result) return { kind: 'skipped' }
  if (result.replacing && result.pendingStorageKey) {
    await removeStoredObject(result.pendingStorageKey)
  }
  log.info(
    { assistant_document_id: id, file_version: fileVersion, reason },
    result.replacing ? 'replacement file not read' : 'document not read'
  )
  return { kind: 'failed', reason }
}

/**
 * Embed the whole document. Best-effort: a failure is logged and only costs
 * the fallback a passage with no embedding yet ranks on.
 */
async function embedWholeDocument(id: AssistantDocumentId, title: string, content: string) {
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
      // Only while the document still holds this text: a replacement staged
      // meanwhile bumps the file version but keeps serving this text, so the
      // version is not the guard; a replacement that took over has new text.
      .where(and(eq(assistantDocuments.id, id), eq(assistantDocuments.content, content)))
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
  const d = assistantDocuments
  const [found] = await db
    .select({
      id: d.id,
      title: d.title,
      status: d.status,
      mimeType: d.mimeType,
      storageKey: d.storageKey,
      byteSize: d.byteSize,
      fileVersion: d.fileVersion,
      pendingMimeType: d.pendingMimeType,
      pendingStorageKey: d.pendingStorageKey,
      pendingByteSize: d.pendingByteSize,
    })
    .from(d)
    .where(and(eq(d.id, id), readingThisVersion(fileVersion)))
  if (!found) return { kind: 'skipped' }
  // A working document's job reads the replacement waiting beside it.
  const replacing = found.status === 'ready'
  const row: IngestRow = replacing
    ? {
        id: found.id,
        title: found.title,
        mimeType: found.pendingMimeType ?? '',
        storageKey: found.pendingStorageKey,
        byteSize: found.pendingByteSize,
        fileVersion: found.fileVersion,
      }
    : found

  const file = await loadFile(row)
  if (file === null) return failDocumentIngest(id, fileVersion, 'upload_incomplete')
  if (file === 'too_large') return failDocumentIngest(id, fileVersion, 'too_large')

  // A PDF's bytes move to the reading thread, so the size is taken first.
  const bytes = file.byteLength
  const extracted = await extractText(row.mimeType, file)
  if ('failed' in extracted) return failDocumentIngest(id, fileVersion, extracted.failed)
  const content = extracted.text.slice(0, ASSISTANT_DOCUMENT_MAX_CONTENT_CHARS)

  const written = await db.transaction(async (tx) => {
    const current = await lockCurrent(tx, id, fileVersion)
    if (!current) return null
    await tx
      .update(assistantDocuments)
      .set({
        // A replacement becomes the document's file in the same write as its
        // text and passages; until now the old file served.
        ...(current.replacing
          ? {
              fileName: current.pendingFileName ?? undefined,
              mimeType: current.pendingMimeType ?? undefined,
              storageKey: current.pendingStorageKey,
              byteSize: current.pendingByteSize,
              embedding: null,
              embeddingModel: null,
              embeddingUpdatedAt: null,
              replacementFailureReason: null,
            }
          : {}),
        ...NO_PENDING_REPLACEMENT,
        content,
        status: 'ready',
        failureReason: null,
        pageCount: extracted.pageCount,
        updatedAt: new Date(),
      })
      .where(eq(assistantDocuments.id, id))
    const parent = { kind: 'document', id } as const
    const chunks = await writeKnowledgeChunks(tx, parent, content)
    await enqueueKnowledgeEmbed(tx, parent, `v${fileVersion}`)
    await tx
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, id))
    // The swapped-out file, read under the lock: removed once this commits.
    const supersededKey =
      current.replacing && current.storageKey !== current.pendingStorageKey
        ? current.storageKey
        : null
    return { chunks, supersededKey }
  })
  if (written === null) return { kind: 'skipped' }
  const { chunks, supersededKey } = written
  if (supersededKey) await removeStoredObject(supersededKey)

  await embedWholeDocument(id, row.title, content)
  log.info(
    {
      assistant_document_id: id,
      file_version: fileVersion,
      bytes,
      chars: content.length,
      truncated: extracted.text.length > content.length,
      chunks,
      replaced: replacing,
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
