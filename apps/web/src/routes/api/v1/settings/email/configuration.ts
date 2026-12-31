import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/settings/email/configuration')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:settings', [
            PERMISSIONS.SETTINGS_MANAGE,
            PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
          ])
          const { configuration } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await configuration())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
