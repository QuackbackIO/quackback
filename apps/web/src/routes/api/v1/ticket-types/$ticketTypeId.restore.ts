import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/ticket-types/$ticketTypeId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const { restoreType } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await restoreType(params.ticketTypeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
