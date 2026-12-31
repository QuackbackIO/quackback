import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/provenance')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const { ticketProvenance } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await ticketProvenance(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
