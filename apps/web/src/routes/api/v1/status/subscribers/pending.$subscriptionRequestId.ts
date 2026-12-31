import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/status/subscribers/pending/$subscriptionRequestId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const { removeSubscriptionRequest } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await removeSubscriptionRequest(params.subscriptionRequestId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
