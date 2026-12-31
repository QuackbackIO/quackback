import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { ticketBatch } from '@/lib/server/domains/api/inbox-bulk-contract'

export const Route = createFileRoute('/api/v1/tickets/bulk')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [PERMISSIONS.TICKET_ASSIGN, PERMISSIONS.TICKET_SET_STATUS])
          const input = await readBoundedJson(request, ticketBatch, 256 * 1024)
          const { updateManyTickets } = await import('@/lib/server/domains/api/inbox-bulk')
          return successResponse(await updateManyTickets(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
