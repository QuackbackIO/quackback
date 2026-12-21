import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversation-attributes/$supportAttributeId/archive')(
  {
    server: {
      handlers: {
        POST: async ({ request, params }) => {
          try {
            await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
            const { archiveDefinition } =
              await import('@/lib/server/domains/api/support-attributes')
            return successResponse(await archiveDefinition(params.supportAttributeId))
          } catch (error) {
            return handleDomainError(error)
          }
        },
      },
    },
  }
)
