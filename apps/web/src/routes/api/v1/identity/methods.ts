import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { signInChanges } from '@/lib/server/domains/api/identity-admin-contract'

export const Route = createFileRoute('/api/v1/identity/methods')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.AUTH_MANAGE])
          const { methods } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(await methods())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, signInChanges, 256 * 1024)
          const { updateMethods } = await import('@/lib/server/domains/api/identity-admin')
          return successResponse(await updateMethods(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
