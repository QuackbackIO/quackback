import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { enforceChanges } from '@/lib/server/domains/api/identity-admin-contract'

export const Route = createFileRoute('/api/v1/identity/domains/$domainId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, enforceChanges, 256 * 1024)
          const { enforceDomain } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(await enforceDomain(auth, params.domainId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const { removeDomain } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(await removeDomain(auth, params.domainId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
