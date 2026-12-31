import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { supportSelection } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/support-sender')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
          })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, supportSelection, 256 * 1024)
          const { chooseSupportSender } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await chooseSupportSender(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
