import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createTicketStatusSchema } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-statuses/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { listStatuses } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await listStatuses())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, createTicketStatusSchema, 256 * 1024)
          const { createStatus } = await import('@/lib/server/domains/api/ticket-options')
          return createdResponse(await createStatus(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
