import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/inbox-views/$inboxViewId/pin')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiScope(auth, 'write:chat')
          const { pinInboxView } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await pinInboxView(auth, params.inboxViewId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiScope(auth, 'write:chat')
          const { unpinInboxView } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await unpinInboxView(auth, params.inboxViewId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
