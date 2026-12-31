import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { teamTarget } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/watchers')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { watchers } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await watchers(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const input = await readBoundedJson(request, teamTarget, 256 * 1024)
          const { addWatcher } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await addWatcher(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
