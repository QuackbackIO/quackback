import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/watch')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          assertApiScope(auth, 'read:account')
          const { watchStatus } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await watchStatus(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          assertApiScope(auth, 'write:account')
          const { watch } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await watch(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
