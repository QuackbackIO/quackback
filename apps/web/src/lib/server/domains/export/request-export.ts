import type { PrincipalId, ExportRunId } from '@quackback/ids'
import { recordAuditEvent, type AuditActor } from '@/lib/server/audit/log'
import { isUniqueViolation } from '@/lib/server/utils/pg-error'
import { ConflictError } from '@/lib/shared/errors'
import { findActiveExportRun, createExportRun, failExportRun } from './export-run.service'
import { enqueueWorkspaceExportJob } from './export-queue'

export class ActiveExport extends ConflictError {
  constructor(readonly runId?: ExportRunId) {
    super('EXPORT_ACTIVE', 'An export is already running')
  }
}

/** Keep the queue, single-active-run constraint and audit trail identical for both entry points. */
export async function requestWorkspaceExport({
  slug,
  principalId,
  actor,
  headers,
}: {
  slug: string
  principalId: PrincipalId
  actor: AuditActor
  headers: Headers
}) {
  const active = await findActiveExportRun()
  if (active) throw new ActiveExport(active.id)
  let run
  try {
    run = await createExportRun({
      fileName: `quackback-export-${slug}-${new Date().toISOString().slice(0, 10)}.zip`,
      initiatedByPrincipalId: principalId,
    })
  } catch (error) {
    if (isUniqueViolation(error)) throw new ActiveExport()
    throw error
  }
  try {
    await enqueueWorkspaceExportJob({ runId: run.id, workspaceSlug: slug })
  } catch (error) {
    await failExportRun(run.id, 'Failed to queue the export job')
    throw error
  }
  await recordAuditEvent({
    event: 'export.workspace.requested',
    actor,
    headers,
    target: { type: 'export', id: 'workspace' },
    metadata: { runId: run.id },
  })
  return run
}
