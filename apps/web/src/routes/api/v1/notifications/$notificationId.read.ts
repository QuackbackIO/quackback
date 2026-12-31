import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/notifications/$notificationId/read')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const { markRead } = await import('@/lib/server/domains/api/account')
          return successResponse(await markRead(auth, params.notificationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
