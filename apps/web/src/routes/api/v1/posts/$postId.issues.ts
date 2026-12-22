import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/posts/$postId/issues')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          const { listPostIssues } = await import('@/lib/server/domains/api/issues')
          return successResponse(await listPostIssues(auth, params.postId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
