import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute(
  '/api/v1/identity/providers/$identityProviderId/domains/$domainId/verify'
)({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const { verifyDomain } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(
            await verifyDomain(auth, params.identityProviderId, params.domainId, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
