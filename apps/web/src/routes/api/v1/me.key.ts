import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/me/key')({
  server: {
    handlers: {
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const { revoke } = await import('@/lib/server/domains/api/keys')
          return successResponse(await revoke(auth, auth.apiKey.id, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
