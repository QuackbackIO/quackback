import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/issues/$issueLinkId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const { removeIssue } = await import('@/lib/server/domains/api/issues')
          return successResponse(await removeIssue(auth, params.ticketId, params.issueLinkId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
