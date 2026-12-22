import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/posts/$postId/conversations')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          const { conversationsForPost } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await conversationsForPost(auth, params.postId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
