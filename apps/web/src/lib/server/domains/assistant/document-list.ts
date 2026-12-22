/**
 * The knowledge-document list for the admin surface, REST and MCP: every
 * live document with its status, failure reason, availability, any
 * replacement file being read or the reason the last one failed, size,
 * type, dates and uploader.
 */
import { db, assistantDocuments, principal, user, and, eq, isNull, sql } from '@/lib/server/db'
import type { AssistantDocumentId, PrincipalId } from '@quackback/ids'
import type {
  KnowledgeDocumentFailureReason,
  KnowledgeDocumentStatus,
} from '@/lib/shared/assistant/knowledge-documents'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { ingestDedupeKey, ingestJobStatuses, readIsStuck } from './document.service'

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
    // Cursors resume by ID. Imports can create a whole batch at one timestamp.
    .orderBy(sql`${d.createdAt} DESC`, sql`${d.id} DESC`)

  // A file being read (a processing row, or a replacement waiting) that is
  // stuck (`readIsStuck`) reads as failed.
  const reading = (r: (typeof rows)[number]) =>
    r.status === 'processing' || (r.status === 'ready' && r.pendingFileName !== null)
  const jobStatus = await ingestJobStatuses(
    db,
    rows.filter(reading).map((r) => ingestDedupeKey(r.id, r.fileVersion))
  )
  return rows.map((r) => {
    const stuck =
      reading(r) &&
      readIsStuck(jobStatus.get(ingestDedupeKey(r.id, r.fileVersion)), r.updatedAt, now)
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
