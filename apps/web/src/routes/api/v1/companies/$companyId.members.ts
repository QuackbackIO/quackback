import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/companies/$companyId/members')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_VIEW })
          assertApiPermissions(auth, [PERMISSIONS.PEOPLE_VIEW])
          const { members } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await members(params.companyId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
