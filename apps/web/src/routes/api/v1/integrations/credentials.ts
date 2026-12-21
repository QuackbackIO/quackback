import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { appCredentials, providerRequest } from '@/lib/server/domains/api/provider-access-contract'

export const Route = createFileRoute('/api/v1/integrations/credentials')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.INTEGRATION_MANAGE])
          const { appConfiguration } = await import('@/lib/server/domains/api/provider-access')
          return successResponse(await appConfiguration(new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, appCredentials, 256 * 1024)
          const { setAppCredentials } = await import('@/lib/server/domains/api/provider-access')
          return successResponse(await setAppCredentials(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, providerRequest, 256 * 1024)
          const { removeAppCredentials } = await import('@/lib/server/domains/api/provider-access')
          return successResponse(await removeAppCredentials(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
