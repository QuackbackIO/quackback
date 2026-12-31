import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { convertBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/posts')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          const { postsForConversation } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await postsForConversation(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_CREATE })
          assertApiPermissions(auth, [
            PERMISSIONS.POST_SET_AUTHOR,
            PERMISSIONS.CONVERSATION_REPLY,
            PERMISSIONS.CONVERSATION_VIEW,
          ])
          const input = await readBoundedJson(request, convertBody, 256 * 1024)
          const { convert } = await import('@/lib/server/domains/api/support-actions')
          return createdResponse(await convert(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
