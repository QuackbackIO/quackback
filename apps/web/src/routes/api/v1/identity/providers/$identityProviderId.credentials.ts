import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { credentialChanges } from '@/lib/server/domains/api/identity-admin-contract'

export const Route = createFileRoute('/api/v1/identity/providers/$identityProviderId/credentials')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, credentialChanges, 256 * 1024)
          const { setSecret } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(
            await setSecret(auth, params.identityProviderId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
