import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { apiIdentity } from '@/lib/server/domains/api/identity'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/me')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          return successResponse(await apiIdentity(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
