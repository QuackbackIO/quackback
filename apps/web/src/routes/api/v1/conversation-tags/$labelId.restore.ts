import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/conversation-tags/$labelId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE_TAGS })
          const { restoreLabel } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await restoreLabel(params.labelId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
