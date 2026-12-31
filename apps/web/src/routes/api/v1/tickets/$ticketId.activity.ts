import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/activity')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { ticketActivity } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await ticketActivity(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
