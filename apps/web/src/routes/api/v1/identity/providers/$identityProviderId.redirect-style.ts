import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { redirectChanges } from '@/lib/server/domains/api/identity-admin-contract'

export const Route = createFileRoute(
  '/api/v1/identity/providers/$identityProviderId/redirect-style'
)({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, redirectChanges, 256 * 1024)
          const { redirectStyle } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(
            await redirectStyle(auth, params.identityProviderId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
