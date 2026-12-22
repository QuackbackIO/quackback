import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/sla')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SET_STATUS,
          })
          const { removeSla } = await import('@/lib/server/domains/api/sla')
          return successResponse(await removeSla(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
