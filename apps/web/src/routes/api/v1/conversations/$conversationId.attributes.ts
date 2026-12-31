import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { setSupportValue } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/conversations/$conversationId/attributes')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { conversationValues } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await conversationValues(auth, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
          })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const input = await readBoundedJson(request, setSupportValue, 256 * 1024)
          const { setConversationValue } =
            await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await setConversationValue(auth, params.conversationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
