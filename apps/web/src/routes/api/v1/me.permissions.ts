import { createFileRoute } from '@tanstack/react-router'
import { effectivePermissions } from '@/lib/server/domains/api/identity'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/me/permissions')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          return successResponse(effectivePermissions(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
