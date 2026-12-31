import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/unwatch')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          assertApiScope(auth, 'write:account')
          const { unwatch } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await unwatch(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
