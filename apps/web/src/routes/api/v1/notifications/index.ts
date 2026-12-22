import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/notifications/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          const { notifications } = await import('@/lib/server/domains/api/account')
          const page = await notifications(auth, new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
