import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { setTicketValueSchema } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/attributes')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { ticketValues } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await ticketValues(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_SET_STATUS })
          assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
          const input = await readBoundedJson(request, setTicketValueSchema, 256 * 1024)
          const { setTicketValue } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await setTicketValue(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
