import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/transcript')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { downloadConversation } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(
            await downloadConversation(auth, params.conversationId, new URL(request.url))
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
