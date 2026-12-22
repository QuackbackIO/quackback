import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversation-tags/$labelId/purge')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE_TAGS })
          const { purgeLabel } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await purgeLabel(params.labelId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
