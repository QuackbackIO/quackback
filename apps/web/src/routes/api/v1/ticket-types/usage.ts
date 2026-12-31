import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/ticket-types/usage')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.TICKET_MANAGE_TYPES])
          const { usage } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await usage())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
