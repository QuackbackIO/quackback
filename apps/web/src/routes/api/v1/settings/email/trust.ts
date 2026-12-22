import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { trust } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/trust')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
          })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, trust, 256 * 1024)
          const { setTrust } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await setTrust(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
