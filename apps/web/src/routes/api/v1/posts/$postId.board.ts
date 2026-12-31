import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { movePostBody } from '@/lib/server/domains/api/feedback-contract'

export const Route = createFileRoute('/api/v1/posts/$postId/board')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_SET_BOARD })
          const input = await readBoundedJson(request, movePostBody, 256 * 1024)
          const { moveApiPost } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await moveApiPost(auth, params.postId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
