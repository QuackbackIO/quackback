import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { messageReaction } from '@/lib/server/domains/api/messages-contract'

export const Route = createFileRoute('/api/v1/messages/$messageId/reaction/remove')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_NOTE })
          assertApiScope(auth, 'write:account')
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_REPLY])
          const input = await readBoundedJson(request, messageReaction, 256 * 1024)
          const { unreact } = await import('@/lib/server/domains/api/messages')
          return successResponse(await unreact(auth, params.messageId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
