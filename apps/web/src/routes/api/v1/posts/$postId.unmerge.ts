import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/posts/$postId/unmerge')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_MERGE })
          const { unmergeApiPost } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await unmergeApiPost(auth, params.postId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
