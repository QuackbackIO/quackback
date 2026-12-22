import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { createFileRoute } from '@tanstack/react-router'
import type { Role } from '@/lib/shared/roles'
import type { AuditActorType } from '@/lib/server/audit/log'
import { logger } from '@/lib/server/logger'
import { internalRouteErrorResponse } from '@/lib/server/domains/api/responses'

const log = logger.child({ component: 'export-workspace' })

/**
 * POST /api/export/workspace - start an async workspace data export.
 * Creates the export_runs row and enqueues the ZIP build; the hub polls
 * GET /api/export/runs/{id} and downloads via GET .../download once completed.
 * At most one active run per deployment (409 while one is in flight).
 * A workspace can always export its own data, so no plan feature gates this.
 */
export async function handleStartWorkspaceExport(request: Request): Promise<Response> {
  const { validateApiWorkspaceAccess } = await import('@/lib/server/functions/workspace')
  const { permissionsForPrincipal } = await import('@/lib/server/policy/permissions')
  const { requestWorkspaceExport, ActiveExport } =
    await import('@/lib/server/domains/export/request-export')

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
    if (!canExportWorkspace(held)) {
      log.warn({ role: validation.principal.role }, 'workspace export access denied')
      return Response.json(
        { error: 'You need permission to export the full workspace.' },
        { status: 403 }
      )
    }

    const run = await requestWorkspaceExport({
      slug: validation.settings.slug,
      principalId: validation.principal.id,
      actor: {
        userId: validation.user.id,
        email: validation.user.email,
        role: validation.principal.role,
        type: validation.principal.type as AuditActorType,
      },
      headers: request.headers,
    })

    log.info({ run_id: run.id }, 'workspace export queued')
    return Response.json({ runId: run.id }, { status: 202 })
  } catch (error) {
    if (error instanceof ActiveExport)
      return Response.json({ error: error.message, runId: error.runId }, { status: 409 })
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
