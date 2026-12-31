import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, createdResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sharePostBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/share-post')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_REPLY })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          const input = await readBoundedJson(request, sharePostBody, 256 * 1024)
          const { share } = await import('@/lib/server/domains/api/support-actions')
          return createdResponse(await share(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
