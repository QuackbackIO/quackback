import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { editTicketType } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-types/$ticketTypeId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { getType } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await getType(params.ticketTypeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, editTicketType, 256 * 1024)
          const { updateType } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await updateType(params.ticketTypeId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const { archiveType } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await archiveType(params.ticketTypeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
