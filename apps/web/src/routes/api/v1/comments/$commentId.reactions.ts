import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { reactionBody } from '@/lib/server/domains/api/feedback-contract'

export const Route = createFileRoute('/api/v1/comments/$commentId/reactions')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:feedback')
          const input = await readBoundedJson(request, reactionBody, 256 * 1024)
          const { reactToComment } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await reactToComment(auth, params.commentId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
