import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiPermissions,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/conversations')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.STATUS_PAGE_PUBLISH])
          const { downtimeThreads } = await import('@/lib/server/domains/api/incident-links')
          return successResponse(await downtimeThreads(auth, params.downtimeId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
