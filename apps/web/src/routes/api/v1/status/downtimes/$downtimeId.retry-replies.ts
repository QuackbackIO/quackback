import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/retry-replies')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
          })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [
            PERMISSIONS.CONVERSATION_VIEW,
            PERMISSIONS.CONVERSATION_REPLY,
            PERMISSIONS.CONVERSATION_VIEW_ALL,
          ])
          const { retryDowntimeReplies } = await import('@/lib/server/domains/api/incident-links')
          return successResponse(await retryDowntimeReplies(auth, params.downtimeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
