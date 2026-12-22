import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { draftAttributeDescriptionsSchema } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/conversation-attributes/draft')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const input = await readBoundedJson(request, draftAttributeDescriptionsSchema, 256 * 1024)
          const { draftAttributeDescriptions } =
            await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await draftAttributeDescriptions(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
