import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiPermissions,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/posts/$postId/status-audience')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.POST_SET_STATUS])
          const { recipients } = await import('@/lib/server/domains/api/post-review')
          return successResponse(await recipients(auth, params.postId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
