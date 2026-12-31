import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { newAttribute } from '@/lib/server/domains/api/company-actions-contract'

export const Route = createFileRoute('/api/v1/company-attributes/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_VIEW })
          const { listCompanyAttributes } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await listCompanyAttributes())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const input = await readBoundedJson(request, newAttribute, 256 * 1024)
          const { createCompanyAttribute } =
            await import('@/lib/server/domains/api/company-actions')
          return createdResponse(await createCompanyAttribute(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
