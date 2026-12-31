import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { previewAttributeDetectionSchema } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/conversation-attributes/preview')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const input = await readBoundedJson(request, previewAttributeDetectionSchema, 256 * 1024)
          const { previewAttribute } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await previewAttribute(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
