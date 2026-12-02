/**
 * Knowledge documents: admin-uploaded files (PDFs and Word documents) whose
 * extracted text grounds Quinn's answers.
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
 * new one.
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
  principal,
  user,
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
  type KnowledgeDocumentFailureReason,
  type KnowledgeDocumentMimeType,
  type KnowledgeDocumentStatus,
} from '@/lib/shared/assistant/knowledge-documents'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

const log = logger.child({ component: 'assistant-documents' })

/** Checks the caller may change a document available to `current`; throws to refuse. */
export type DocumentAuthorizer = (current: AssistantAvailability) => void

/** A live document's current availability, under a row lock; throws when it is gone. */
async function lockDocument(
  tx: Transaction,
  id: AssistantDocumentId,
  authorize: DocumentAuthorizer | undefined
) {
  const [current] = await tx
    .select({
      id: assistantDocuments.id,
      title: assistantDocuments.title,
      storageKey: assistantDocuments.storageKey,
      fileVersion: assistantDocuments.fileVersion,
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

/**
 * A live document's availability, for a check made before any byte moves
 * (the decisive check runs again under the row lock); null when it is gone.
 */
export async function getAssistantDocumentAvailability(
  id: AssistantDocumentId
): Promise<AssistantAvailability | null> {
  const [row] = await db
    .select({
      agent: assistantDocuments.availableToAgent,
      copilot: assistantDocuments.availableToCopilot,
    })
    .from(assistantDocuments)
    .where(and(eq(assistantDocuments.id, id), isNull(assistantDocuments.deletedAt)))
  return row ?? null
}

export { DOCX_MIME_TYPE, sniffDocumentType }

/** The queue that reads an uploaded file into text and passages. */
export const DOCUMENT_INGEST_QUEUE = 'assistant-document-ingest'
export const DOCUMENT_INGEST_MAX_ATTEMPTS = 3

/** Bytes per upload part when object storage is not configured. */
export const DOCUMENT_UPLOAD_PART_BYTES = 4 * 1024 * 1024

/** A refusal the person uploading can act on: a wrong type, an oversize file, a bad ticket. */
export class DocumentIngestError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}

export class DocumentNotFoundError extends DocumentIngestError {
  constructor() {
    super('Document not found.', 404)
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
    throw new DocumentIngestError('Upload a PDF or Word document.')
  }
  if (input.byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
    throw new DocumentIngestError('The file is too large. The limit is 50 MB.', 413)
  }
  if (input.byteSize <= 0) throw new DocumentIngestError('The file is empty.')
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
function ingestDedupeKey(documentId: AssistantDocumentId, fileVersion: number): string {
  return `${documentId}:v${fileVersion}`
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
        throw new DocumentIngestError('This upload was already added, or has expired.', 409)
      }
    }
    if (input.replaceId) {
      const current = await lockDocument(tx, input.replaceId, input.authorize)
      const fileVersion = current.fileVersion + 1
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
          fileVersion,
          updatedAt: new Date(),
        })
        .where(eq(assistantDocuments.id, current.id))
      // The old file's passages go now: until the new one is read the
      // document answers nothing, rather than answering from the old file.
      await tx
        .delete(assistantKnowledgeChunks)
        .where(eq(assistantKnowledgeChunks.documentId, current.id))
      await tx
        .delete(assistantDocumentUploadParts)
        .where(eq(assistantDocumentUploadParts.documentId, current.id))
      oldStorageKey = current.storageKey
      staged = { id: current.id, title: current.title, status: 'processing', fileVersion }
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

  if (oldStorageKey && oldStorageKey !== input.storageKey) {
    await deleteObject(oldStorageKey).catch((err) =>
      log.warn({ err, assistant_document_id: staged.id }, 'replaced document object not removed')
    )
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
    throw new DocumentIngestError('The file does not look like a PDF or Word document.')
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
// Rename, delete, list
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

/** Set which assistants may use a document. Its file and passages are untouched. */
export async function setAssistantDocumentAvailability(
  id: AssistantDocumentId,
  availability: AssistantAvailability,
  authorize?: DocumentAuthorizer
): Promise<void> {
  assertDocumentId(id)
  await db.transaction(async (tx) => {
    await lockDocument(tx, id, authorize)
    await tx
      .update(assistantDocuments)
      .set({
        availableToAgent: availability.agent,
        availableToCopilot: availability.copilot,
        updatedAt: new Date(),
      })
      .where(eq(assistantDocuments.id, id))
  })
  log.info({ assistant_document_id: id, ...availability }, 'assistant document availability set')
}

/**
 * Soft-delete a document: it leaves every retrieval index at once. Its
 * passages and any waiting upload parts go too, so they no longer take
 * space in the nearest-neighbour search.
 */
export async function deleteAssistantDocument(
  id: AssistantDocumentId,
  authorize?: DocumentAuthorizer
) {
  assertDocumentId(id)
  await db.transaction(async (tx) => {
    try {
      await lockDocument(tx, id, authorize)
    } catch (err) {
      // Already gone: deleting it again is not an error.
      if (err instanceof DocumentNotFoundError) return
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
  })
  log.info({ assistant_document_id: id }, 'assistant document deleted')
}

export interface AssistantDocumentListItem {
  id: AssistantDocumentId
  title: string
  fileName: string
  mimeType: string
  status: KnowledgeDocumentStatus
  failureReason: KnowledgeDocumentFailureReason | null
  byteSize: number | null
  pageCount: number | null
  /** Which assistants may use it. */
  availability: AssistantAvailability
  createdAt: Date
  updatedAt: Date
  uploadedBy: { id: PrincipalId; name: string | null } | null
}

/**
 * List live documents for the admin surface, newest first. A document whose
 * ingest job has failed while the row still says `processing` (the worker
 * died mid-read) reads as failed, so the page never shows a spinner forever.
 */
export async function listAssistantDocuments(
  now = new Date()
): Promise<AssistantDocumentListItem[]> {
  const d = assistantDocuments
  const rows = await db
    .select({
      id: d.id,
      title: d.title,
      fileName: d.fileName,
      mimeType: d.mimeType,
      status: d.status,
      failureReason: d.failureReason,
      byteSize: d.byteSize,
      pageCount: d.pageCount,
      availableToAgent: d.availableToAgent,
      availableToCopilot: d.availableToCopilot,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      fileVersion: d.fileVersion,
      uploaderId: d.createdById,
      uploaderName: sql<string | null>`coalesce(${principal.displayName}, ${user.name})`,
    })
    .from(d)
    .leftJoin(principal, eq(principal.id, d.createdById))
    .leftJoin(user, eq(user.id, principal.userId))
    .where(isNull(d.deletedAt))
    .orderBy(sql`${d.createdAt} DESC`)

  // A processing row is stuck when its ingest job has failed (out of
  // attempts, or reaped after its worker died). A job still queued or
  // running is not stuck however long the queue is; a row whose job row is
  // gone (pruned) falls back to its age.
  const ingestKeys = rows
    .filter((r) => r.status === 'processing')
    .map((r) => ingestDedupeKey(r.id, r.fileVersion))
  const jobStatus = new Map<string, string>()
  if (ingestKeys.length > 0) {
    const jobs = await db.execute<{ dedupe_key: string; status: string }>(sql`
      SELECT dedupe_key, status FROM job_queue
      WHERE queue = ${DOCUMENT_INGEST_QUEUE}
        AND dedupe_key IN (${sql.join(
          ingestKeys.map((k) => sql`${k}`),
          sql`, `
        )})`)
    for (const job of jobs) jobStatus.set(job.dedupe_key, job.status)
  }
  const staleBefore = now.getTime() - KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS
  return rows.map((r) => {
    const job = jobStatus.get(ingestDedupeKey(r.id, r.fileVersion))
    const stale =
      r.status === 'processing' &&
      (job === 'failed' || (job === undefined && r.updatedAt.getTime() < staleBefore))
    return {
      id: r.id,
      title: r.title,
      fileName: r.fileName,
      mimeType: r.mimeType,
      status: stale ? 'failed' : r.status,
      failureReason: stale ? 'unreadable' : (r.failureReason ?? null),
      byteSize: r.byteSize,
      pageCount: r.pageCount,
      availability: { agent: r.availableToAgent, copilot: r.availableToCopilot },
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      uploadedBy: r.uploaderId ? { id: r.uploaderId, name: r.uploaderName } : null,
    }
  })
}
