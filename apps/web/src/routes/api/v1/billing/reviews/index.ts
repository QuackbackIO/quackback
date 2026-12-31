import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { billingError } from '@/lib/server/domains/api/billing-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { billingRequest } from '@/lib/server/domains/api/billing-contract'

export const Route = createFileRoute('/api/v1/billing/reviews/')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.BILLING_MANAGE })

          const input = await readBoundedJson(request, billingRequest, 4096)
          const { reviewBilling } = await import('@/lib/server/domains/billing/api')
          return successResponse(await reviewBilling(auth, input.workspaceId, input.selection))
        } catch (error) {
          return billingError(error)
        }
      },
    },
  },
})
