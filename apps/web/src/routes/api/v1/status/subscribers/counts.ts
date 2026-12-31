import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/status/subscribers/counts')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.STATUS_PAGE_MANAGE])
          const { statusCounts } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await statusCounts())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
