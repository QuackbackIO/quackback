import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/settings/email/addresses/$addressId/send-test')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          assertApiScope(auth, 'write:account')
          const { testAddress } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await testAddress(auth, params.addressId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
