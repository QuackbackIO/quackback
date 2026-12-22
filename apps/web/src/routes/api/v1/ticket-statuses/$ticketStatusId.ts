import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { editTicketStatus } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-statuses/$ticketStatusId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, editTicketStatus, 256 * 1024)
          const { updateStatus } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await updateStatus(params.ticketStatusId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const { removeStatus } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await removeStatus(params.ticketStatusId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
