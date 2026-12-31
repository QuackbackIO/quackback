import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { senderSelection } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/sender')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [
            PERMISSIONS.SETTINGS_MANAGE,
            PERMISSIONS.BOARD_MANAGE,
            PERMISSIONS.CHANGELOG_MANAGE,
            PERMISSIONS.STATUS_PAGE_MANAGE,
          ])
          const { sender } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await sender(auth, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, senderSelection, 256 * 1024)
          const { chooseSender } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await chooseSender(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
