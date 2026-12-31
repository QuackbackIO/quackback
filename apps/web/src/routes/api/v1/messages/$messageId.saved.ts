import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/messages/$messageId/saved')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_NOTE })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_REPLY])
          const { save } = await import('@/lib/server/domains/api/messages')
          return successResponse(await save(auth, params.messageId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_NOTE })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_REPLY])
          const { unsave } = await import('@/lib/server/domains/api/messages')
          return successResponse(await unsave(auth, params.messageId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
