import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/sla-policies/office-hours')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.SLA_MANAGE])
          const { getSlaOfficeHoursAction } = await import('@/lib/server/domains/api/sla')
          return successResponse(await getSlaOfficeHoursAction())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
