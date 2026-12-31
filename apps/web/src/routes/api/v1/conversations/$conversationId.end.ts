import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { endBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/end')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SET_STATUS,
          })
          const input = await readBoundedJson(request, endBody, 256 * 1024)
          const { end } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await end(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
