import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { mergeLead } from '@/lib/server/domains/api/audience-contract'

export const Route = createFileRoute('/api/v1/users/$principalId/merge')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          const input = await readBoundedJson(request, mergeLead, 256 * 1024)
          const { merge } = await import('@/lib/server/domains/api/audience')
          return successResponse(await merge(params.principalId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
