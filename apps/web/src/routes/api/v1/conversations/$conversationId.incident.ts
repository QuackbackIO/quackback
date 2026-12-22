import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiPermissions,
  assertApiScope,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { linkChoice } from '@/lib/server/domains/api/incident-links-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/incident')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.STATUS_PAGE_PUBLISH])
          const { conversationIncident } = await import('@/lib/server/domains/api/incident-links')
          return successResponse(await conversationIncident(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
          })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [
            PERMISSIONS.CONVERSATION_VIEW,
            PERMISSIONS.CONVERSATION_REPLY,
          ])
          const input = await readBoundedJson(request, linkChoice, 256 * 1024)
          const { linkIncident } = await import('@/lib/server/domains/api/incident-links')
          return successResponse(await linkIncident(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
