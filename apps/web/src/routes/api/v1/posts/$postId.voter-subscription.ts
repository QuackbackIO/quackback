import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { voterNoticeLevel } from '@/lib/server/domains/api/post-review-contract'

export const Route = createFileRoute('/api/v1/posts/$postId/voter-subscription')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.POST_VOTE_ON_BEHALF,
          })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          const input = await readBoundedJson(request, voterNoticeLevel, 256 * 1024)
          const { subscribeVoter } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await subscribeVoter(auth, params.postId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
