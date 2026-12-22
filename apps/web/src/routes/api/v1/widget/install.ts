import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/widget/install')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:feedback')
          const { installStatus } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await installStatus())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
