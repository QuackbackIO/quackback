import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversation-tags/usage')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.CONVERSATION_MANAGE_TAGS])
          const { labelUsage } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await labelUsage())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
