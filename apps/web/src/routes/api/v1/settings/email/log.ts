import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/settings/email/log')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE])
          const { recentLog } = await import('@/lib/server/domains/api/email-delivery')
          return successResponse(await recentLog())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
