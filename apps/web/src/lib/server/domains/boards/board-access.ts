import { createHash } from 'node:crypto'
import { isValidTypeId, type SegmentId, type BoardId } from '@quackback/ids'
import { db, boards, segments, and, eq, isNull, inArray, sql } from '@/lib/server/db'
import { recordAuditEventInTransaction, type AuditActor } from '@/lib/server/audit/log'
import { NotFoundError, PreconditionFailedError, ValidationError } from '@/lib/shared/errors'
import { normalizeBoardAccess } from '@/lib/shared/schemas/boards'
import type { BoardAccess } from '@/lib/shared/db-types'
import { segmentSyncLockName } from '../segments/segment-sync-lock'

function view(id: BoardId, value: BoardAccess) {
  // Normalize into a stable key order, independent of PostgreSQL JSONB serialization.
  const access = normalizeBoardAccess(value)
  const revision = createHash('sha256')
    .update(JSON.stringify([id, access]))
    .digest('hex')
  return { access, revision }
}
const missing = () => new NotFoundError('BOARD_NOT_FOUND', 'Board not found')
const active = (id: BoardId) => and(eq(boards.id, id), isNull(boards.deletedAt))

export async function getBoardAccess(id: BoardId) {
  const row = await db.query.boards.findFirst({ where: active(id), columns: { access: true } })
  if (!row) throw missing()
  return view(id, row.access)
}

export async function updateBoardAccess(
  id: BoardId,
  access: BoardAccess,
  actor: AuditActor,
  revision?: string,
  headers?: Headers
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ access: boards.access })
      .from(boards)
      .where(active(id))
      .for('update')
    if (!before) throw missing()
    if (revision !== undefined && revision !== view(id, before.access).revision) {
      throw new PreconditionFailedError(
        'REVISION_MISMATCH',
        'Board access changed. Read the current policy and review your changes again.'
      )
    }
    const refs = [
      ...new Set(
        (['view', 'vote', 'comment', 'submit'] as const).flatMap((k) =>
          access[k] === 'segments' ? access.segments[k] : []
        )
      ),
    ].sort()
    if (refs.length) {
      const ids = refs.map((value) => {
        if (!isValidTypeId(value, 'segment'))
          throw new ValidationError('VALIDATION_ERROR', 'Invalid segment ID')
        return value as SegmentId
      })
      // The deleter takes this same lock exclusively *before* checking board
      // references. A row lock alone would leave a race with that check.
      const locks = ids.map((segmentId) => sql`(${segmentSyncLockName(segmentId)})`)
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(k.name,0))
       FROM (VALUES ${sql.join(locks, sql`, `)}) AS k(name) ORDER BY k.name`)
      const found = await tx
        .select({ id: segments.id })
        .from(segments)
        .where(and(inArray(segments.id, ids), isNull(segments.deletedAt)))
      if (found.length !== ids.length)
        throw new ValidationError(
          'VALIDATION_ERROR',
          'Select only active segments in this workspace'
        )
    }
    await tx.update(boards).set({ access }).where(active(id))
    await recordAuditEventInTransaction(tx, {
      event: 'board.access.changed',
      actor,
      headers,
      target: { type: 'board', id },
      before: { access: before.access },
      after: { access },
    })
    return view(id, access)
  })
}
