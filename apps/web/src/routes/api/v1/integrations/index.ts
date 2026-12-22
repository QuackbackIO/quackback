import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/integrations/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_VIEW })
          const { listIntegrations } = await import('@/lib/server/domains/api/integrations')
          return successResponse(await listIntegrations())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
