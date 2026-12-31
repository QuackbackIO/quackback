import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { emailTest } from '@/lib/server/domains/api/email-delivery-contract'

export const Route = createFileRoute('/api/v1/settings/email/test')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          assertApiWriteAccess(auth, [
            PERMISSIONS.SETTINGS_MANAGE,
            PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
            PERMISSIONS.BOARD_MANAGE,
            PERMISSIONS.CHANGELOG_MANAGE,
            PERMISSIONS.STATUS_PAGE_MANAGE,
            PERMISSIONS.SETTINGS_MODERATION,
          ])
          const input = await readBoundedJson(request, emailTest, 256 * 1024)
          const { testTemplate } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await testTemplate(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
