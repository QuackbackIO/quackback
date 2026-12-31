import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { destinationSelection } from '@/lib/server/domains/api/integrations-contract'

export const Route = createFileRoute('/api/v1/integrations/$integrationId/destination')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, destinationSelection, 256 * 1024)
          const { setDestination } = await import('@/lib/server/domains/api/integrations')
          return successResponse(
            await setDestination(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
