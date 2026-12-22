import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { qualify } from '@/lib/server/domains/api/company-actions-contract'

export const Route = createFileRoute('/api/v1/users/$principalId/company/qualify')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.COMPANY_MANAGE })
          const input = await readBoundedJson(request, qualify, 256 * 1024)
          const { qualifyUser } = await import('@/lib/server/domains/api/company-actions')
          return successResponse(await qualifyUser(params.principalId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
