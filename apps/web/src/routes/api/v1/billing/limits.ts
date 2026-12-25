import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/billing/limits')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:billing', [PERMISSIONS.BILLING_MANAGE])
          const { billingLimits } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await billingLimits(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
