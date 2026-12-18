/**
 * Knowledge documents: admin-uploaded files (PDFs and Word documents) whose
 * extracted text grounds Quackback AI's answers.
 *
 * An upload is stored and answered at once; reading it happens in the
 * background. Every upload path (`stageAssistantDocument`) writes the
 * document row with status `processing` and queues the
 * `assistant-document-ingest` job (`./document-ingest`) in one transaction.
 * The file itself lands in object storage when it is configured, or in
 * `assistant_document_upload_parts` when it is not, so a worker on another
 * machine can read it either way.
 *
 * Two ways in:
 * - With object storage: a signed PUT, then a confirm that creates the row
 *   (`./document-signed-upload`).
 * - Without it: the browser POSTs the file to the direct upload route,
 *   which streams the body in under the size limit and calls
 *   `createAssistantDocumentFromBytes`.
 *
 * Replace file keeps the row (id, title, and anything later attached to it)
 * and bumps `file_version`; the ingest job only writes for the version it
 * was queued for, so a slow job for the old file can never land over the
 * new one. A working (`ready`) document keeps serving its current file while
 * the new one waits in the `pending_*` columns: the job swaps it in when it
 * reads, or keeps the current file and records `replacement_failure_reason`.
 * A document that never worked takes the new file in place at once.
 *
 * Availability: each document says whether the Agent, Copilot, both or
 * neither may use it. A new document gets the availability its uploader
 * chose; Replace file keeps the document's own. Every change to an existing
 * document takes an `authorize` check that sees its current availability
 * under a row lock, in the same transaction as the write.
 */
import {
  db,
  assistantDocuments,
  assistantDocumentUploadParts,
  assistantDocumentPendingUploads,
  assistantKnowledgeChunks,
  and,
  eq,
  isNull,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { isValidTypeId, type AssistantDocumentId, type PrincipalId } from '@quackback/ids'
import { isS3Usable, uploadObject, generateStorageKey, deleteObject } from '@/lib/server/storage/s3'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import {
  DOCX_MIME_TYPE,
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS,
  KNOWLEDGE_DOCUMENT_STORAGE_PREFIX,
  isKnowledgeDocumentMimeType,
  sniffDocumentType,
  type KnowledgeDocumentMimeType,
  type KnowledgeDocumentStatus,
  type KnowledgeUploadRefusal,
} from '@/lib/shared/assistant/knowledge-documents'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

const log = logger.child({ component: 'assistant-documents' })

/** Checks the caller may change a document available to `current`; throws to refuse. */
export type DocumentAuthorizer = (current: AssistantAvailability) => void

/** A live document's current availability, under a row lock; throws when it is gone. */
export async function lockDocument(
  tx: Transaction,
  id: AssistantDocumentId,
  authorize: DocumentAuthorizer | undefined
) {
  const [current] = await tx
    .select({
      id: assistantDocuments.id,
      title: assistantDocuments.title,
      status: assistantDocuments.status,
      storageKey: assistantDocuments.storageKey,
      pendingFileName: assistantDocuments.pendingFileName,
      pendingStorageKey: assistantDocuments.pendingStorageKey,
      fileVersion: assistantDocuments.fileVersion,
      updatedAt: assistantDocuments.updatedAt,
      availableToAgent: assistantDocuments.availableToAgent,
      availableToCopilot: assistantDocuments.availableToCopilot,
    })
    .from(assistantDocuments)
    .where(and(eq(assistantDocuments.id, id), isNull(assistantDocuments.deletedAt)))
    .for('update')
  if (!current) throw new DocumentNotFoundError()
  authorize?.({ agent: current.availableToAgent, copilot: current.availableToCopilot })
  return current
}

export { DOCX_MIME_TYPE, sniffDocumentType }

/** The queue that reads an uploaded file into text and passages. */
export const DOCUMENT_INGEST_QUEUE = 'assistant-document-ingest'
export const DOCUMENT_INGEST_MAX_ATTEMPTS = 3

/** The columns of a replacement file waiting to be read, cleared. */
export const NO_PENDING_REPLACEMENT = {
  pendingFileName: null,
  pendingMimeType: null,
  pendingStorageKey: null,
  pendingByteSize: null,
} as const

/** Bytes per upload part when object storage is not configured. */
export const DOCUMENT_UPLOAD_PART_BYTES = 4 * 1024 * 1024

/**
 * A refusal the person uploading can act on: a wrong type, an oversize file, a
 * bad ticket. `code` says which, for the admin to word in the teammate's
 * language; a refusal with no upload meaning (a missing title) has none.
 */
export class DocumentIngestError extends Error {
  readonly statusCode: number
  readonly code: KnowledgeUploadRefusal | null
  constructor(message: string, statusCode = 400, code: KnowledgeUploadRefusal | null = null) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

export class DocumentNotFoundError extends DocumentIngestError {
  constructor() {
    super('Document not found.', 404, 'document_gone')
  }
}

/** A title from a file name: the name without its extension. */
export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim()
  return (base || fileName.trim() || 'Untitled document').slice(0, 200)
}

/**
 * A document id from the browser: a well-formed id, or not found. A
 * malformed one would otherwise fail inside the query as a server error.
 */
export function assertDocumentId(id: string): asserts id is AssistantDocumentId {
  if (!isValidTypeId(id, 'assistant_document')) throw new DocumentNotFoundError()
}

/** Refuse a file the job could never read, before anything is stored. */
export function assertUploadable(input: { mimeType: string; byteSize: number }): void {
  if (!isKnowledgeDocumentMimeType(input.mimeType)) {
    throw new DocumentIngestError('Upload a PDF or Word document.', 400, 'unsupported_type')
  }
  if (input.byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
    throw new DocumentIngestError('The file is too large. The limit is 50 MB.', 413, 'too_large')
  }
  if (input.byteSize <= 0) throw new DocumentIngestError('The file is empty.', 400, 'empty')
}

export interface StageInput {
  title?: string
  fileName: string
  mimeType: KnowledgeDocumentMimeType
  byteSize: number
  storageKey: string | null
  /** The file itself, when object storage is not configured. */
  bytes: Uint8Array | null
  createdById: PrincipalId | null
  /** Which assistants may use a new document. Replace file keeps the document's own. */
  availability: AssistantAvailability
  replaceId?: AssistantDocumentId
  /**
   * A signed upload's key, claimed in the same transaction: the pending row
   * is deleted, and a key with no pending row (confirmed already, or swept)
   * is refused.
   */
  claimPendingKey?: string
  /** For Replace file: sees the document's current availability, under the row lock. */
  authorize?: DocumentAuthorizer
}

export interface StagedDocument {
  id: AssistantDocumentId
  title: string
  status: KnowledgeDocumentStatus
  fileVersion: number
}

async function writeUploadParts(
  tx: Transaction,
  documentId: AssistantDocumentId,
  fileVersion: number,
  bytes: Uint8Array
): Promise<void> {
  // One statement per part, so no single bind carries the whole file.
  for (let part = 0; part * DOCUMENT_UPLOAD_PART_BYTES < bytes.byteLength; part++) {
    const start = part * DOCUMENT_UPLOAD_PART_BYTES
    const slice = bytes.subarray(start, start + DOCUMENT_UPLOAD_PART_BYTES)
    await tx.insert(assistantDocumentUploadParts).values({
      documentId,
      fileVersion,
      part,
      bytes: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength),
    })
  }
}

/** The ingest job's dedupe key: one job per version of a document's file. */
export function ingestDedupeKey(documentId: AssistantDocumentId, fileVersion: number): string {
  return `${documentId}:v${fileVersion}`
}

/** The ingest jobs' statuses (queued, running, completed, failed) by dedupe key. */
export async function ingestJobStatuses(
  executor: Pick<typeof db, 'execute'>,
  keys: string[]
): Promise<Map<string, string>> {
  const statuses = new Map<string, string>()
  if (keys.length === 0) return statuses
  const jobs = await executor.execute<{ dedupe_key: string; status: string }>(sql`
    SELECT dedupe_key, status FROM job_queue
    WHERE queue = ${DOCUMENT_INGEST_QUEUE}
      AND dedupe_key IN (${sql.join(
        keys.map((k) => sql`${k}`),
        sql`, `
      )})`)
  for (const job of jobs) statuses.set(job.dedupe_key, job.status)
  return statuses
}

/**
 * Whether a file being read (a first read, or a replacement waiting) is
 * stuck: its ingest job has failed (out of attempts, or reaped after its
 * worker died). A job still queued or running is not stuck however long the
 * queue is. A file whose job is gone (pruned), or finished without reading
 * it (run by a replica that predates replacements), falls back to its age:
 * a job that just finished may have committed after the row was read.
 */
export function readIsStuck(job: string | undefined, updatedAt: Date, now: Date): boolean {
  if (job === 'failed') return true
  const old = updatedAt.getTime() < now.getTime() - KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS
  return (job === undefined || job === 'completed') && old
}

/** Queue the ingest of one version of a document's file, in the caller's transaction. */
export async function enqueueDocumentIngest(
  tx: Transaction,
  documentId: AssistantDocumentId,
  fileVersion: number
): Promise<void> {
  await enqueueJob({
    queue: DOCUMENT_INGEST_QUEUE,
    dedupeKey: ingestDedupeKey(documentId, fileVersion),
    payload: { documentId, fileVersion },
    maxAttempts: DOCUMENT_INGEST_MAX_ATTEMPTS,
    executor: tx,
  })
}

/**
 * Write the row (new, or the replaced one) with status `processing`, the
 * file's parts when there is no object storage, and the ingest job, in one
 * transaction. Returns the row; removes a replaced file's old object after
 * the commit.
 */
export async function stageAssistantDocument(input: StageInput): Promise<StagedDocument> {
  if (input.replaceId) assertDocumentId(input.replaceId)
  const { staged, oldStorageKey } = await db.transaction(async (tx) => {
    let staged: StagedDocument
    let oldStorageKey: string | null = null
    if (input.claimPendingKey) {
      const claimed = await tx
        .delete(assistantDocumentPendingUploads)
        .where(eq(assistantDocumentPendingUploads.storageKey, input.claimPendingKey))
        .returning({ key: assistantDocumentPendingUploads.storageKey })
      if (claimed.length === 0) {
        throw new DocumentIngestError(
          'This upload was already added, or has expired.',
          409,
          'upload_incomplete'
        )
      }
    }
    if (input.replaceId) {
      const current = await lockDocument(tx, input.replaceId, input.authorize)
      const fileVersion = current.fileVersion + 1
      // Any earlier file still waiting is superseded; its parts go now.
      await tx
        .delete(assistantDocumentUploadParts)
        .where(eq(assistantDocumentUploadParts.documentId, current.id))
      if (current.status === 'ready') {
        // A working document keeps serving its current file, passages and
        // all, until the new one is read (`./document-ingest` swaps it in).
        await tx
          .update(assistantDocuments)
          .set({
            pendingFileName: input.fileName,
            pendingMimeType: input.mimeType,
            pendingStorageKey: input.storageKey,
            pendingByteSize: input.byteSize,
            replacementFailureReason: null,
            fileVersion,
            updatedAt: new Date(),
          })
          .where(eq(assistantDocuments.id, current.id))
        oldStorageKey = current.pendingStorageKey
        staged = { id: current.id, title: current.title, status: 'ready', fileVersion }
      } else {
        // Nothing works yet (still reading, or never read): the new file
        // takes the old one's place at once.
        await tx
          .update(assistantDocuments)
          .set({
            fileName: input.fileName,
            mimeType: input.mimeType,
            storageKey: input.storageKey,
            byteSize: input.byteSize,
            status: 'processing',
            failureReason: null,
            pageCount: null,
            content: '',
            embedding: null,
            embeddingModel: null,
            embeddingUpdatedAt: null,
            ...NO_PENDING_REPLACEMENT,
            replacementFailureReason: null,
            fileVersion,
            updatedAt: new Date(),
          })
          .where(eq(assistantDocuments.id, current.id))
        await tx
          .delete(assistantKnowledgeChunks)
          .where(eq(assistantKnowledgeChunks.documentId, current.id))
        oldStorageKey = current.storageKey
        staged = { id: current.id, title: current.title, status: 'processing', fileVersion }
      }
    } else {
      const [row] = await tx
        .insert(assistantDocuments)
        .values({
          title: (input.title?.trim() || titleFromFileName(input.fileName)).slice(0, 200),
          fileName: input.fileName,
          mimeType: input.mimeType,
          storageKey: input.storageKey,
          byteSize: input.byteSize,
          content: '',
          status: 'processing',
          availableToAgent: input.availability.agent,
          availableToCopilot: input.availability.copilot,
          createdById: input.createdById,
        })
        .returning({
          id: assistantDocuments.id,
          title: assistantDocuments.title,
          fileVersion: assistantDocuments.fileVersion,
        })
      staged = { id: row.id, title: row.title, status: 'processing', fileVersion: row.fileVersion }
    }
    if (input.bytes) await writeUploadParts(tx, staged.id, staged.fileVersion, input.bytes)
    await enqueueDocumentIngest(tx, staged.id, staged.fileVersion)
    return { staged, oldStorageKey }
  })

  // The file this one supersedes: the old file of a document that never
  // worked, or an earlier replacement still waiting to be read.
  if (oldStorageKey && oldStorageKey !== input.storageKey) {
    await removeStoredObject(oldStorageKey)
  }
  log.info(
    {
      assistant_document_id: staged.id,
      file_version: staged.fileVersion,
      bytes: input.byteSize,
      stored: input.storageKey !== null,
    },
    input.replaceId ? 'assistant document file replaced' : 'assistant document uploaded'
  )
  return staged
}

export interface CreateFromBytesInput {
  title?: string
  fileName: string
  mimeType: string
  bytes: Uint8Array
  createdById: PrincipalId | null
  availability: AssistantAvailability
  replaceId?: AssistantDocumentId
  authorize?: DocumentAuthorizer
}

/**
 * Store an uploaded file whose bytes are in hand (the direct upload route)
 * and queue it to be read. The file goes to object storage when it is
 * usable, else into upload parts.
 */
export async function createAssistantDocumentFromBytes(
  input: CreateFromBytesInput
): Promise<StagedDocument> {
  assertUploadable({ mimeType: input.mimeType, byteSize: input.bytes.byteLength })
  const mimeType = input.mimeType as KnowledgeDocumentMimeType
  if (sniffDocumentType(input.bytes) !== mimeType) {
    throw new DocumentIngestError(
      'The file does not look like a PDF or Word document.',
      400,
      'unsupported_type'
    )
  }

  if (input.replaceId) assertDocumentId(input.replaceId)

  let storageKey: string | null = null
  if (isS3Usable()) {
    storageKey = generateStorageKey(KNOWLEDGE_DOCUMENT_STORAGE_PREFIX, input.fileName)
    await uploadObject(storageKey, input.bytes, mimeType)
  }
  try {
    return await stageAssistantDocument({
      title: input.title,
      fileName: input.fileName,
      mimeType,
      byteSize: input.bytes.byteLength,
      storageKey,
      bytes: storageKey ? null : input.bytes,
      createdById: input.createdById,
      availability: input.availability,
      replaceId: input.replaceId,
      authorize: input.authorize,
    })
  } catch (err) {
    // Nothing points at the object the refused upload stored.
    if (storageKey) await removeStoredObject(storageKey)
    throw err
  }
}

/** Remove a stored object nothing points at; a failure is logged, and the sweep retries. */
export async function removeStoredObject(key: string): Promise<void> {
  await deleteObject(key).catch((err) =>
    log.warn({ err, storage_key: key }, 'unused knowledge document object not removed')
  )
}

// ---------------------------------------------------------------------------
// Rename, delete (the list is in ./document-list)
// ---------------------------------------------------------------------------

/** Rename a document. Its file and passages are untouched. */
export async function renameAssistantDocument(
  id: AssistantDocumentId,
  title: string,
  authorize?: DocumentAuthorizer
): Promise<void> {
  assertDocumentId(id)
  const trimmed = title.trim()
  if (!trimmed) throw new DocumentIngestError('A title is required.')
  await db.transaction(async (tx) => {
    await lockDocument(tx, id, authorize)
    await tx
      .update(assistantDocuments)
      .set({ title: trimmed.slice(0, 200), updatedAt: new Date() })
      .where(eq(assistantDocuments.id, id))
  })
  log.info({ assistant_document_id: id }, 'assistant document renamed')
}

/**
 * Soft-delete a document: it leaves every retrieval index at once. Its
 * passages and any waiting upload parts go too, so they no longer take
 * space in the nearest-neighbour search, and after the commit its stored
 * files (the current one and a replacement still waiting) are removed. An
 * ingest job still running for it writes nothing: the document is deleted.
 */
export async function deleteAssistantDocument(
  id: AssistantDocumentId,
  authorize?: DocumentAuthorizer
) {
  assertDocumentId(id)
  const storedKeys = await db.transaction(async (tx) => {
    let current: Awaited<ReturnType<typeof lockDocument>>
    try {
      current = await lockDocument(tx, id, authorize)
    } catch (err) {
      // Already gone: deleting it again is not an error.
      if (err instanceof DocumentNotFoundError) return []
      throw err
    }
    await tx
      .update(assistantDocuments)
      .set({ deletedAt: new Date() })
      .where(eq(assistantDocuments.id, id))
    await tx.delete(assistantKnowledgeChunks).where(eq(assistantKnowledgeChunks.documentId, id))
    await tx
      .delete(assistantDocumentUploadParts)
      .where(eq(assistantDocumentUploadParts.documentId, id))
    return [current.storageKey, current.pendingStorageKey].filter((k): k is string => k !== null)
  })
  for (const key of storedKeys) await removeStoredObject(key)
  log.info({ assistant_document_id: id }, 'assistant document deleted')
}

/**
 * Clear a failed replacement from a document's row. A replacement still
 * recorded as waiting whose read is stuck (`readIsStuck`: the list reports
 * it failed) is discarded too: the version moves on, so a late job for it
 * writes nothing, and its stored file is removed after the commit. One
 * still being read (a newer Replace file) is left alone. The document's
 * current file is untouched.
 */
export async function dismissAssistantDocumentReplacement(
  id: AssistantDocumentId,
  authorize?: DocumentAuthorizer,
  now = new Date()
): Promise<void> {
  assertDocumentId(id)
  const discardedKey = await db.transaction(async (tx) => {
    const current = await lockDocument(tx, id, authorize)
    // A document still being read for the first time has no replacement.
    if (current.status !== 'ready') return null
    const jobs = await ingestJobStatuses(tx, [ingestDedupeKey(id, current.fileVersion)])
    const waiting =
      current.pendingFileName !== null &&
      readIsStuck(jobs.get(ingestDedupeKey(id, current.fileVersion)), current.updatedAt, now)
    await tx
      .update(assistantDocuments)
      .set({
        replacementFailureReason: null,
        ...(waiting ? { ...NO_PENDING_REPLACEMENT, fileVersion: current.fileVersion + 1 } : {}),
      })
      .where(eq(assistantDocuments.id, id))
    if (waiting) {
      await tx
        .delete(assistantDocumentUploadParts)
        .where(eq(assistantDocumentUploadParts.documentId, id))
    }
    return waiting ? current.pendingStorageKey : null
  })
  if (discardedKey) await removeStoredObject(discardedKey)
  log.info({ assistant_document_id: id }, 'assistant document replacement dismissed')
}
