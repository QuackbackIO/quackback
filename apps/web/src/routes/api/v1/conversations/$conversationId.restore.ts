import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SET_STATUS,
          })
          const { restoreSpam } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await restoreSpam(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
