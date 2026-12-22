import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sharedReply } from '@/lib/server/domains/api/incident-links-contract'

export const Route = createFileRoute('/api/v1/status/incidents/$incidentId/reply')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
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
          const input = await readBoundedJson(request, sharedReply, 256 * 1024)
          const { planIncidentReply } = await import('@/lib/server/domains/api/incident-links')
          return successResponse(await planIncidentReply(auth, params.incidentId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
