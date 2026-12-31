import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversation-attributes/$supportAttributeId/restore')(
  {
    server: {
      handlers: {
        POST: async ({ request, params }) => {
          try {
            await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
            const { restoreDefinition } =
              await import('@/lib/server/domains/api/support-attributes')
            return successResponse(await restoreDefinition(params.supportAttributeId))
          } catch (error) {
            return handleDomainError(error)
          }
        },
      },
    },
  }
)
