import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiScope,
  assertApiPermissions,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { updateSync } from '@/lib/server/domains/api/status-sync-contract'

export const Route = createFileRoute('/api/v1/integrations/$integrationId/status-sync')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiScope(auth, 'read:access')
          assertApiPermissions(auth, [
            PERMISSIONS.STATUS_VIEW,
            PERMISSIONS.POST_VIEW_PRIVATE,
            PERMISSIONS.TICKET_VIEW,
            PERMISSIONS.TICKET_VIEW_ALL,
          ])
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.INTEGRATION_MANAGE])
          const { syncDetails } = await import('@/lib/server/domains/api/status-sync')
          return successResponse(await syncDetails(params.integrationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request, params }) => {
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
          const input = await readBoundedJson(request, updateSync, 256 * 1024)
          const { mapStatuses } = await import('@/lib/server/domains/api/status-sync')
          return successResponse(
            await mapStatuses(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
