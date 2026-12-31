import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/notifications/archive')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const { archiveRead } = await import('@/lib/server/domains/api/account')
          return successResponse(await archiveRead(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
