import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { muteLength } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/tickets/$ticketId/mute')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TICKET_VIEW })
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, muteLength, 256 * 1024)
          const { mute } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await mute(auth, params.ticketId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
