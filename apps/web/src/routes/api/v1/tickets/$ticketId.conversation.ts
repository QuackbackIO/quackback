import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { pairBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/conversation')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_CREATE })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW])
          const input = await readBoundedJson(request, pairBody, 256 * 1024)
          const { pairTicket } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await pairTicket(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
