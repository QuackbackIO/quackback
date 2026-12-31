import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/posts/$postId/merge-preview')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          const { preview } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await preview(params.postId, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
