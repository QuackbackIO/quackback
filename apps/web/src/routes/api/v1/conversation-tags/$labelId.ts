import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { editLabelBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversation-tags/$labelId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE_TAGS })
          const input = await readBoundedJson(request, editLabelBody, 256 * 1024)
          const { editLabel } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await editLabel(params.labelId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE_TAGS })
          const { archiveLabel } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await archiveLabel(params.labelId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
