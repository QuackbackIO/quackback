import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { companyLink } from '@/lib/server/domains/api/company-actions-contract'

export const Route = createFileRoute('/api/v1/users/$principalId/company')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_VIEW })
          const { getForUser } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await getForUser(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const input = await readBoundedJson(request, companyLink, 256 * 1024)
          const { attach } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await attach(params.principalId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const { detach } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await detach(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
