import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/read')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_SET_STATUS })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const { readTicket } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await readTicket(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
