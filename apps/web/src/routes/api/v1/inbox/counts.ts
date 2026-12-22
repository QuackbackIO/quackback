import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/inbox/counts')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [
            PERMISSIONS.CONVERSATION_VIEW,
            PERMISSIONS.TICKET_VIEW,
          ])
          const { inboxCounts } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await inboxCounts(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
