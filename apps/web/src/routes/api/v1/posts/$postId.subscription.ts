import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { postNoticeLevel } from '@/lib/server/domains/api/post-review-contract'

export const Route = createFileRoute('/api/v1/posts/$postId/subscription')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          assertApiScope(auth, 'read:account')
          const { subscription } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await subscription(auth, params.postId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, postNoticeLevel, 256 * 1024)
          const { changeSubscription } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await changeSubscription(auth, params.postId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
