import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/post-views/$postViewId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_EDIT })
          const { deletePostView } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await deletePostView(auth, params.postViewId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
