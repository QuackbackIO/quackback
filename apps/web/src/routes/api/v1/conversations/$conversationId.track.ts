import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sharePostBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/track')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.POST_VOTE_ON_BEHALF,
          })
          assertApiPermissions(auth, [
            PERMISSIONS.POST_VIEW_PRIVATE,
            PERMISSIONS.CONVERSATION_REPLY,
            PERMISSIONS.CONVERSATION_VIEW,
          ])
          const input = await readBoundedJson(request, sharePostBody, 256 * 1024)
          const { track } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await track(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
