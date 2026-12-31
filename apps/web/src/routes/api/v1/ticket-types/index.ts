import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createTicketTypeSchema } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-types/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { listTypes } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await listTypes())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, createTicketTypeSchema, 256 * 1024)
          const { createType } = await import('@/lib/server/domains/api/ticket-options')
          return createdResponse(await createType(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
