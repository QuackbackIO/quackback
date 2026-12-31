import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/messages/saved')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiScope(auth, 'read:account')
          const { saved } = await import('@/lib/server/domains/api/messages')
          return successResponse(await saved(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
