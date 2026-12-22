import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { conversationBatch } from '@/lib/server/domains/api/inbox-bulk-contract'

export const Route = createFileRoute('/api/v1/conversations/bulk')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.CONVERSATION_ASSIGN,
            PERMISSIONS.CONVERSATION_SET_STATUS,
            PERMISSIONS.CONVERSATION_SET_TAGS,
            PERMISSIONS.CONVERSATION_MANAGE,
            PERMISSIONS.CONVERSATION_REPLY,
          ])
          const input = await readBoundedJson(request, conversationBatch, 256 * 1024)
          const { updateManyConversations } = await import('@/lib/server/domains/api/inbox-bulk')
          return successResponse(await updateManyConversations(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
