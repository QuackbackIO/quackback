import { createFileRoute } from '@tanstack/react-router'
import { isTypeId } from '@quackback/ids'
import type { ExportRunRecord } from '@/lib/server/domains/export/export-run.service'
import type { Role } from '@/lib/shared/roles'
import type { AuditActorType } from '@/lib/server/audit/log'
import { logger } from '@/lib/server/logger'
import { internalRouteErrorResponse } from '@/lib/server/domains/api/responses'

const log = logger.child({ component: 'export-workspace' })

// The run's primary key is also its retry receipt. Never enqueue or audit
// the same attempt twice, even if the ZIP has already finished building.
function previousAttempt(run: ExportRunRecord, principalId: string) {
  if (run.initiatedByPrincipalId !== principalId) {
    return Response.json({ error: 'Invalid export id' }, { status: 400 })
  }
  if (run.status === 'failed') {
    return Response.json({ error: 'Export failed' }, { status: 422 })
  }
  return Response.json({ runId: run.id }, { status: 202 })
}

/**
 * POST /api/export/workspace - start an async workspace data export.
 * Creates the export_runs row and enqueues the ZIP build; the hub polls
 * GET /api/export/runs/{id} and downloads via GET .../download once completed.
 * At most one active run per deployment (409 while one is in flight).
 * A workspace can always export its own data, so no plan feature gates this.
 */
export async function handleStartWorkspaceExport(request: Request): Promise<Response> {
  const { isUniqueViolation } = await import('@/lib/server/utils/pg-error')
  const { validateApiWorkspaceAccess } = await import('@/lib/server/functions/workspace')
  const { permissionsForPrincipal } = await import('@/lib/server/policy/permissions')
  const { PERMISSIONS } = await import('@/lib/shared/permissions')
  const { findActiveExportRun, findExportRun, createExportRun, failExportRun } =
    await import('@/lib/server/domains/export/export-run.service')
  const { enqueueWorkspaceExportJob } = await import('@/lib/server/domains/export/export-queue')
  const { recordAuditEvent } = await import('@/lib/server/audit/log')

  log.info('workspace export requested')
  try {
    const validation = await validateApiWorkspaceAccess()
    if (!validation.success) {
      return Response.json({ error: validation.error }, { status: validation.status })
    }

    const held = await permissionsForPrincipal(
      validation.principal.id,
      validation.principal.role as Role
    )
    if (!held.has(PERMISSIONS.SETTINGS_MANAGE)) {
      log.warn({ role: validation.principal.role }, 'workspace export access denied')
      return Response.json({ error: 'Only admins can export data' }, { status: 403 })
    }

    const id = request.headers.get('X-Quackback-Export-Id')
    if (id !== null && !isTypeId(id, 'export_run')) {
      return Response.json({ error: 'Invalid export id' }, { status: 400 })
    }
    const active = await findActiveExportRun()
    if (active) {
      // A retry can arrive after our ZIP completed and the next run
      // started. This active run cannot confirm or disprove that attempt.
      if (id) {
        const prior = active.id === id ? active : await findExportRun(id)
        if (prior) return previousAttempt(prior, validation.principal.id)
      }
      return Response.json(
        { error: 'An export is already running', runId: active.id },
        { status: 409 }
      )
    }

    const slug = validation.settings.slug
    const fileName = `quackback-export-${slug}-${new Date().toISOString().slice(0, 10)}.zip`

    let run
    try {
      run = await createExportRun({
        ...(id ? { id } : {}),
        fileName,
        initiatedByPrincipalId: validation.principal.id,
      })
    } catch (error) {
      // Either this attempt has already committed, or another export won
      // the single-active-run index. Only look it up on a collision.
      if (isUniqueViolation(error)) {
        const prior = id && (await findExportRun(id))
        if (prior) return previousAttempt(prior, validation.principal.id)
        return Response.json({ error: 'An export is already running' }, { status: 409 })
      }
      throw error
    }

    try {
      await enqueueWorkspaceExportJob({ runId: run.id, workspaceSlug: slug })
    } catch (error) {
      // No orphan pending row holding the single active slot hostage.
      await failExportRun(run.id, 'Failed to queue the export job')
      throw error
    }

    await recordAuditEvent({
      event: 'export.workspace.requested',
      actor: {
        userId: validation.user.id,
        email: validation.user.email,
        role: validation.principal.role,
        type: validation.principal.type as AuditActorType,
      },
      headers: request.headers,
      target: { type: 'export', id: 'workspace' },
      metadata: { runId: run.id },
    })

    log.info({ run_id: run.id }, 'workspace export queued')
    return Response.json({ runId: run.id }, { status: 202 })
  } catch (error) {
    log.error({ err: error }, 'workspace export request failed')
    return internalRouteErrorResponse()
  }
}

export const Route = createFileRoute('/api/export/workspace')({
  server: {
    handlers: {
      POST: ({ request }) => handleStartWorkspaceExport(request),
    },
  },
})
