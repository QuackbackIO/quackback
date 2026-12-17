import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { billingError } from '@/lib/server/domains/api/billing-response'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/billing/invoices')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:billing', [PERMISSIONS.BILLING_MANAGE])

          const { billingRead } = await import('@/lib/server/domains/billing/api')
          return successResponse(await billingRead(auth, 'invoices'))
        } catch (error) {
          return billingError(error)
        }
      },
    },
  },
})
