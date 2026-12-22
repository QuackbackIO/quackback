import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { postLockBody } from '@/lib/server/domains/api/feedback-contract'

export const Route = createFileRoute('/api/v1/posts/$postId/comments-lock')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_EDIT })
          const input = await readBoundedJson(request, postLockBody, 256 * 1024)
          const { lockApiPost } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await lockApiPost(auth, params.postId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
