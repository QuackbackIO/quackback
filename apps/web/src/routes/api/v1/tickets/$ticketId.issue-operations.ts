import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { issueCreate } from '@/lib/server/domains/api/issues-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/issue-operations')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const input = await readBoundedJson(request, issueCreate, 256 * 1024)
          const { sendIssue } = await import('@/lib/server/domains/api/issues')
          return successResponse(await sendIssue(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
