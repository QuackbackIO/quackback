import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { billingError } from '@/lib/server/domains/api/billing-response'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/billing/reviews/$reviewId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.BILLING_MANAGE })

          const { billingReview } = await import('@/lib/server/domains/billing/api')
          return successResponse(await billingReview(auth, params.reviewId))
        } catch (error) {
          return billingError(error)
        }
      },
    },
  },
})
