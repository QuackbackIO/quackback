import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { issueReference } from '@/lib/server/domains/api/issues-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/issues')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { listTicketIssues } = await import('@/lib/server/domains/api/issues')
          return successResponse(await listTicketIssues(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const input = await readBoundedJson(request, issueReference, 256 * 1024)
          const { linkIssue } = await import('@/lib/server/domains/api/issues')
          return successResponse(await linkIssue(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
