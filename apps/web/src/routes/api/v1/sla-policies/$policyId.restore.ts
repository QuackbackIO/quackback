import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/sla-policies/$policyId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SLA_MANAGE })
          const { restorePolicy } = await import('@/lib/server/domains/api/sla')
          return successResponse(await restorePolicy(params.policyId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
