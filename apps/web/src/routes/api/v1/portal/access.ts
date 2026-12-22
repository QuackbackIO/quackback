import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { accessPolicy } from '@/lib/server/domains/api/portal-contract'

export const Route = createFileRoute('/api/v1/portal/access')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { getPortalAccess } = await import('@/lib/server/domains/api/portal')
          return successResponse(await getPortalAccess())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, accessPolicy, 256 * 1024)
          const { setPortalAccess } = await import('@/lib/server/domains/api/portal')
          return successResponse(await setPortalAccess(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
