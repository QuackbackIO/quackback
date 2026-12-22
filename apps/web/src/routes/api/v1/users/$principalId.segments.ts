import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/users/$principalId/segments')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_VIEW })
          assertApiPermissions(auth, [PERMISSIONS.PEOPLE_VIEW])
          const { userSegmentsForPerson } = await import('@/lib/server/domains/api/audience')
          return successResponse(await userSegmentsForPerson(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
