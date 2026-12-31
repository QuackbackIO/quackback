import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/keys/$keyId/rotate')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const { rotate } = await import('@/lib/server/domains/api/keys')
          return successResponse(await rotate(auth, params.keyId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
