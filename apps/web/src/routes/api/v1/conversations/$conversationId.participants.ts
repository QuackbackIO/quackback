import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { participantAddress } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/participants')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { participants } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await participants(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_REPLY })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const input = await readBoundedJson(request, participantAddress, 256 * 1024)
          const { addParticipant } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await addParticipant(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
