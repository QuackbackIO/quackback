import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { ticketStageLabels } from '@/lib/server/domains/api/ticket-options-contract'

export const Route = createFileRoute('/api/v1/ticket-statuses/stages')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { getStageLabels } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await getStageLabels())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_MANAGE_TYPES })
          const input = await readBoundedJson(request, ticketStageLabels, 256 * 1024)
          const { setStageLabels } = await import('@/lib/server/domains/api/ticket-options')
          return successResponse(await setStageLabels(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
