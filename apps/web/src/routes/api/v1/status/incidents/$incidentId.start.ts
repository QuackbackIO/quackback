import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/status/incidents/$incidentId/start')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
          const { startWindow } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await startWindow(params.incidentId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
