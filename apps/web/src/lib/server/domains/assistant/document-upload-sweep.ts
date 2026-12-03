/**
 * The `assistant-document-upload-sweep` job: remove what an upload left
 * behind that no document will ever use.
 *
 * - A signed upload handed to a browser and never confirmed (the tab was
 *   closed, the confirm was refused): its stored object and pending row.
 * - Upload parts whose document no longer waits for them (deleted, replaced,
 *   or already read). The ingest job removes its own parts; this catches the
 *   ones a dead worker or a race left.
 *
 * Inert (`hasStaleUploads`) while there is nothing to sweep.
 */
import {
  db,
  assistantDocumentPendingUploads,
  assistantDocumentUploadParts,
  assistantDocuments,
  inArray,
  lt,
  sql,
} from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { deleteObject } from '@/lib/server/storage/s3'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'assistant-document-upload-sweep' })

/** A pending upload this old is abandoned: its ticket expired long ago. */
export const STALE_PENDING_UPLOAD_MS = 2 * 60 * 60 * 1000

/** Upload parts this old with no document waiting for them are orphans. */
export const STALE_UPLOAD_PARTS_MS = 60 * 60 * 1000

/** Pending uploads removed per run; the next run takes the rest. */
const SWEEP_BATCH = 200

/**
 * Parts no document is waiting for: deleted, another file version, or not
 * being read (neither a first read nor a replacement waiting).
 */
function orphanParts(before: Date) {
  const p = assistantDocumentUploadParts
  const d = assistantDocuments
  return sql`${p.createdAt} < ${before.toISOString()}::timestamptz AND NOT EXISTS (
    SELECT 1 FROM ${d}
    WHERE ${d.id} = ${p.documentId}
      AND (${d.status} = 'processing' OR (${d.status} = 'ready' AND ${d.pendingFileName} IS NOT NULL))
      AND ${d.deletedAt} IS NULL AND ${d.fileVersion} = ${p.fileVersion}
  )`
}

/** Whether anything is old enough to sweep. */
export async function hasStaleUploads(now = new Date()): Promise<boolean> {
  const rows = await db.execute<{ stale: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM ${assistantDocumentPendingUploads}
      WHERE ${assistantDocumentPendingUploads.createdAt} < ${new Date(now.getTime() - STALE_PENDING_UPLOAD_MS).toISOString()}::timestamptz
    ) OR EXISTS (
      SELECT 1 FROM ${assistantDocumentUploadParts}
      WHERE ${orphanParts(new Date(now.getTime() - STALE_UPLOAD_PARTS_MS))}
    ) AS stale`)
  return [...rows][0]?.stale === true
}

/** Remove abandoned uploads and orphaned parts. Returns how many of each went. */
export async function sweepStaleUploads(
  now = new Date()
): Promise<{ objects: number; parts: number }> {
  const pending = await db
    .select({ key: assistantDocumentPendingUploads.storageKey })
    .from(assistantDocumentPendingUploads)
    .where(
      lt(
        assistantDocumentPendingUploads.createdAt,
        new Date(now.getTime() - STALE_PENDING_UPLOAD_MS)
      )
    )
    .limit(SWEEP_BATCH)

  const removed: string[] = []
  for (const { key } of pending) {
    try {
      await deleteObject(key)
      removed.push(key)
    } catch (err) {
      // Kept, so the next run tries again.
      log.warn({ err, storage_key: key }, 'abandoned upload object not removed')
    }
  }
  if (removed.length > 0) {
    await db
      .delete(assistantDocumentPendingUploads)
      .where(inArray(assistantDocumentPendingUploads.storageKey, removed))
  }

  const parts = await db
    .delete(assistantDocumentUploadParts)
    .where(orphanParts(new Date(now.getTime() - STALE_UPLOAD_PARTS_MS)))
    .returning({ documentId: assistantDocumentUploadParts.documentId })

  if (removed.length > 0 || parts.length > 0) {
    log.info({ objects: removed.length, parts: parts.length }, 'stale uploads swept')
  }
  return { objects: removed.length, parts: parts.length }
}

export const runDocumentUploadSweep: JobHandler = async () => {
  await sweepStaleUploads()
}
