import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { updateInboxView } from '@/lib/server/domains/api/inbox-contract'

export const Route = createFileRoute('/api/v1/inbox-views/$inboxViewId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_MANAGE_VIEWS,
          })
          const input = await readBoundedJson(request, updateInboxView, 256 * 1024)
          const { changeInboxView } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await changeInboxView(auth, params.inboxViewId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_MANAGE_VIEWS,
          })
          const { deleteInboxView } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await deleteInboxView(auth, params.inboxViewId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
