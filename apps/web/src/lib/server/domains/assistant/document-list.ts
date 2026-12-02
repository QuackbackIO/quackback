/**
 * The knowledge-document list for the admin surface, REST and MCP: every
 * live document with its status, failure reason, availability, any
 * replacement file being read or the reason the last one failed, size,
 * type, dates and uploader.
 */
import { db, assistantDocuments, principal, user, and, eq, isNull, sql } from '@/lib/server/db'
import type { AssistantDocumentId, PrincipalId } from '@quackback/ids'
import {
  KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS,
  type KnowledgeDocumentFailureReason,
  type KnowledgeDocumentStatus,
} from '@/lib/shared/assistant/knowledge-documents'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { DOCUMENT_INGEST_QUEUE, ingestDedupeKey } from './document.service'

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
  /**
   * The name of a replacement file being read; the document keeps serving
   * its current file meanwhile. Null when none waits.
   */
  replacementFileName: string | null
  /** Why the last replacement file could not be read; the current file still serves. */
  replacementFailure: KnowledgeDocumentFailureReason | null
  createdAt: Date
  updatedAt: Date
  uploadedBy: { id: PrincipalId; name: string | null } | null
}

/**
 * List live documents for the admin surface, newest first. A document whose
 * ingest job has failed while the row still says `processing` (the worker
 * died mid-read) reads as failed, so the page never shows a spinner forever;
 * a replacement file in the same state reads as a failed replacement.
 */
export async function listAssistantDocuments(
  now = new Date(),
  /** Only this document (a single-item read); still a list, empty when it is gone. */
  only?: AssistantDocumentId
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
      pendingFileName: d.pendingFileName,
      replacementFailureReason: d.replacementFailureReason,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      fileVersion: d.fileVersion,
      uploaderId: d.createdById,
      uploaderName: sql<string | null>`coalesce(${principal.displayName}, ${user.name})`,
    })
    .from(d)
    .leftJoin(principal, eq(principal.id, d.createdById))
    .leftJoin(user, eq(user.id, principal.userId))
    .where(only ? and(isNull(d.deletedAt), eq(d.id, only)) : isNull(d.deletedAt))
    .orderBy(sql`${d.createdAt} DESC`)

  // A file being read (a processing row, or a replacement waiting) is stuck
  // when its ingest job has failed (out of attempts, or reaped after its
  // worker died). A job still queued or running is not stuck however long
  // the queue is. A row whose job is gone (pruned), or finished without
  // reading it (run by a replica that predates replacements), falls back to
  // its age: a job that just finished may have committed after the row was
  // read here.
  const reading = (r: (typeof rows)[number]) =>
    r.status === 'processing' || (r.status === 'ready' && r.pendingFileName !== null)
  const ingestKeys = rows.filter(reading).map((r) => ingestDedupeKey(r.id, r.fileVersion))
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
    const job = reading(r) ? jobStatus.get(ingestDedupeKey(r.id, r.fileVersion)) : undefined
    const stuck =
      reading(r) &&
      (job === 'failed' ||
        ((job === undefined || job === 'completed') && r.updatedAt.getTime() < staleBefore))
    const failedRead = stuck && r.status === 'processing'
    const replacing = r.status === 'ready' && r.pendingFileName !== null
    return {
      id: r.id,
      title: r.title,
      fileName: r.fileName,
      mimeType: r.mimeType,
      status: failedRead ? 'failed' : r.status,
      failureReason: failedRead ? 'unreadable' : (r.failureReason ?? null),
      byteSize: r.byteSize,
      pageCount: r.pageCount,
      availability: { agent: r.availableToAgent, copilot: r.availableToCopilot },
      replacementFileName: replacing && !stuck ? r.pendingFileName : null,
      replacementFailure: replacing && stuck ? 'unreadable' : (r.replacementFailureReason ?? null),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      uploadedBy: r.uploaderId ? { id: r.uploaderId, name: r.uploaderName } : null,
    }
  })
}
