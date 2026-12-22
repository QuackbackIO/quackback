import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/users/$principalId/block')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })
          const { blockStatus } = await import('@/lib/server/domains/api/audience')
          return successResponse(await blockStatus(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          const { blockUser } = await import('@/lib/server/domains/api/audience')
          return successResponse(await blockUser(auth, params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          const { unblockUser } = await import('@/lib/server/domains/api/audience')
          return successResponse(await unblockUser(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
