import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { socialCredentials, socialProvider } from '@/lib/server/domains/api/developers-contract'

export const Route = createFileRoute('/api/v1/identity/oauth')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.AUTH_MANAGE])
          const { oauthProviders } = await import('@/lib/server/domains/api/developers')
          return successResponse(await oauthProviders())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, socialCredentials, 256 * 1024)
          const { saveOAuth } = await import('@/lib/server/domains/api/developers')
          return successResponse(await saveOAuth(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AUTH_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, socialProvider, 256 * 1024)
          const { removeOAuth } = await import('@/lib/server/domains/api/developers')
          return successResponse(await removeOAuth(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
