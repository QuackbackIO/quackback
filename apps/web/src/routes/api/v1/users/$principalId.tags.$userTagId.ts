import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/users/$principalId/tags/$userTagId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          const { untag } = await import('@/lib/server/domains/api/audience')
          return successResponse(await untag(params.principalId, params.userTagId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
