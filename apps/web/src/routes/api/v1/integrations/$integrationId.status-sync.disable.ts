import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { connection } from '@/lib/server/domains/api/status-sync-contract'

export const Route = createFileRoute('/api/v1/integrations/$integrationId/status-sync/disable')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiPermissions(auth, [
            PERMISSIONS.STATUS_VIEW,
            PERMISSIONS.POST_VIEW_PRIVATE,
            PERMISSIONS.TICKET_VIEW,
            PERMISSIONS.TICKET_VIEW_ALL,
            PERMISSIONS.POST_SET_STATUS,
            PERMISSIONS.TICKET_SET_STATUS,
          ])
          const input = await readBoundedJson(request, connection, 256 * 1024)
          const { disableSync } = await import('@/lib/server/domains/api/status-sync')
          return successResponse(
            await disableSync(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
