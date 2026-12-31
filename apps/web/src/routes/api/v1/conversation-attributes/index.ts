import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createAttributeSchema } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/conversation-attributes/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { definitions } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await definitions(new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const input = await readBoundedJson(request, createAttributeSchema, 256 * 1024)
          const { createConversationAttribute } =
            await import('@/lib/server/domains/api/support-attributes')
          return createdResponse(await createConversationAttribute(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
