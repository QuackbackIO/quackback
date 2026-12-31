import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson, readOptionalJson } from '@/lib/server/domains/api/bounded-json'
import { forwarding, clearAddress } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/forwarding')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
          })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, forwarding, 256 * 1024)
          const { setForwarding } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await setForwarding(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
          })
          assertApiScope(auth, 'write:access')
          const input = await readOptionalJson(request, clearAddress, 4096)
          const { clearForwarding } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await clearForwarding(auth, request.headers, input.address))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
