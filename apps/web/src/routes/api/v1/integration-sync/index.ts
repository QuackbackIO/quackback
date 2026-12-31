import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/integration-sync/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_VIEW })
          const { listOperations } = await import('@/lib/server/domains/api/integration-sync')
          const page = await listOperations(auth, new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
