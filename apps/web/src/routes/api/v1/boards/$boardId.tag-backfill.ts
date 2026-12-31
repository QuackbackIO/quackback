import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/boards/$boardId/tag-backfill')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.TAG_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE, PERMISSIONS.POST_SET_TAGS])
          const { backfill } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await backfill(params.boardId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
