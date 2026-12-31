import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/settings/email/preview')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          assertApiReadAccess(auth, 'read:settings', [
            PERMISSIONS.SETTINGS_MANAGE,
            PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
            PERMISSIONS.BOARD_MANAGE,
            PERMISSIONS.CHANGELOG_MANAGE,
            PERMISSIONS.STATUS_PAGE_MANAGE,
            PERMISSIONS.SETTINGS_MODERATION,
          ])
          const { preview } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await preview(auth, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
