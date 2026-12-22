import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/domains/detail')({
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
          const { domainDetail } = await import('@/lib/server/domains/api/domains')
          return successResponse(await domainDetail(auth, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
