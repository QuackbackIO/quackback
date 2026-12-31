import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiWriteAccess,
  assertApiScope,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { messageEdit } from '@/lib/server/domains/api/messages-contract'

export const Route = createFileRoute('/api/v1/messages/$messageId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [
            PERMISSIONS.CONVERSATION_VIEW,
            PERMISSIONS.TICKET_VIEW,
          ])
          const { message } = await import('@/lib/server/domains/api/messages')
          return successResponse(await message(auth, params.messageId, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          assertApiWriteAccess(auth, [
            PERMISSIONS.CONVERSATION_NOTE,
            PERMISSIONS.CONVERSATION_REPLY,
            PERMISSIONS.TICKET_NOTE,
            PERMISSIONS.TICKET_REPLY,
          ])
          const input = await readBoundedJson(request, messageEdit, 256 * 1024)
          const { edit } = await import('@/lib/server/domains/api/messages')
          return successResponse(await edit(auth, params.messageId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          assertApiWriteAccess(auth, [
            PERMISSIONS.CONVERSATION_NOTE,
            PERMISSIONS.CONVERSATION_REPLY,
            PERMISSIONS.TICKET_NOTE,
            PERMISSIONS.TICKET_REPLY,
            PERMISSIONS.CONVERSATION_MANAGE,
          ])
          const { remove } = await import('@/lib/server/domains/api/messages')
          return successResponse(await remove(auth, params.messageId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
