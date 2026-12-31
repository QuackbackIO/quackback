import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { participantTarget } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/participants/remove')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_REPLY })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const input = await readBoundedJson(request, participantTarget, 256 * 1024)
          const { removeParticipant } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await removeParticipant(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
