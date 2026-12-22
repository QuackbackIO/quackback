import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { linkBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/links')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          const { links } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await links(auth, params.ticketId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          const input = await readBoundedJson(request, linkBody, 256 * 1024)
          const { link } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await link(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_ASSIGN })
          const input = await readBoundedJson(request, linkBody, 256 * 1024)
          const { unlink } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await unlink(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
