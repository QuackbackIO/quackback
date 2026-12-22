import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute(
  '/api/v1/settings/email/sending-domains/$sendingDomainId/verify'
)({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const { verifyDomain } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await verifyDomain(auth, params.sendingDomainId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
