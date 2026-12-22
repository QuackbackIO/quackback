import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { assignTag } from '@/lib/server/domains/api/audience-contract'

export const Route = createFileRoute('/api/v1/users/$principalId/tags')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })
          const { userTagsForPerson } = await import('@/lib/server/domains/api/audience')
          return successResponse(await userTagsForPerson(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          const input = await readBoundedJson(request, assignTag, 256 * 1024)
          const { addTag } = await import('@/lib/server/domains/api/audience')
          return successResponse(await addTag(params.principalId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
