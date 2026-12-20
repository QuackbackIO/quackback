import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { createFileRoute } from '@tanstack/react-router'
import type { Role } from '@/lib/shared/roles'
import { logger } from '@/lib/server/logger'
import { internalRouteErrorResponse } from '@/lib/server/domains/api/responses'

const log = logger.child({ component: 'export-runs' })

/**
 * GET /api/export/runs - export history for the hub page. Newest first,
 * capped list; the hub polls in-flight runs by id via GET .../runs/{id}.
 */
export async function handleListExportRuns(): Promise<Response> {
  const { validateApiWorkspaceAccess } = await import('@/lib/server/functions/workspace')
  const { permissionsForPrincipal } = await import('@/lib/server/policy/permissions')
  const { listExportRuns } = await import('@/lib/server/domains/export/export-run.service')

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
      return Response.json(
        { error: 'You need permission to export the full workspace.' },
        { status: 403 }
      )
    }

    const runs = await listExportRuns()
    return Response.json({ runs })
  } catch (error) {
    log.error({ err: error }, 'list export runs failed')
    return internalRouteErrorResponse()
  }
}

export const Route = createFileRoute('/api/export/runs')({
  server: {
    handlers: {
      GET: () => handleListExportRuns(),
    },
  },
})
