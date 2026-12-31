import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { messageAnchor } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/unread')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_SET_STATUS })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW, PERMISSIONS.CONVERSATION_REPLY])
          const input = await readBoundedJson(request, messageAnchor, 256 * 1024)
          const { unreadTicket } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await unreadTicket(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
