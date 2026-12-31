import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { statusOrder } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-statuses/order')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, statusOrder, 256 * 1024)
          const { reorder } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await reorder(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
