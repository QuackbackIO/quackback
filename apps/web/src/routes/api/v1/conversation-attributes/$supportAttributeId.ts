import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { patchAttribute } from '@/lib/server/domains/api/support-attributes-contract'

export const Route = createFileRoute('/api/v1/conversation-attributes/$supportAttributeId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const input = await readBoundedJson(request, patchAttribute, 256 * 1024)
          const { updateDefinition } = await import('@/lib/server/domains/api/support-attributes')
          return successResponse(await updateDefinition(params.supportAttributeId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
