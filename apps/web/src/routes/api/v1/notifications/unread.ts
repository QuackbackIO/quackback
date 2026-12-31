import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/notifications/unread')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          const { unread } = await import('@/lib/server/domains/api/account')
          return successResponse(await unread(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
