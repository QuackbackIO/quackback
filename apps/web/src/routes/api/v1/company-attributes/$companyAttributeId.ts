import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { editAttribute } from '@/lib/server/domains/api/company-actions-contract'

export const Route = createFileRoute('/api/v1/company-attributes/$companyAttributeId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const input = await readBoundedJson(request, editAttribute, 256 * 1024)
          const { editCompanyAttribute } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await editCompanyAttribute(params.companyAttributeId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const { removeCompanyAttribute } =
            await import('@/lib/server/domains/api/company-actions')
          return successResponse(await removeCompanyAttribute(params.companyAttributeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
