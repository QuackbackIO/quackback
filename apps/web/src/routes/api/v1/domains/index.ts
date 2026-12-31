import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { domainName } from '@/lib/server/domains/api/domains-contract'

export const Route = createFileRoute('/api/v1/domains/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [
            PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
            PERMISSIONS.SETTINGS_MANAGE,
            PERMISSIONS.AUTH_MANAGE,
          ])
          const { addedDomains } = await import('@/lib/server/domains/api/domains')
          return successResponse(await addedDomains())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readBoundedJson(request, domainName, 256 * 1024)
          const { add } = await import('@/lib/server/domains/api/domains')
          return successResponse(await add(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readBoundedJson(request, domainName, 256 * 1024)
          const { remove } = await import('@/lib/server/domains/api/domains')
          return successResponse(await remove(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
