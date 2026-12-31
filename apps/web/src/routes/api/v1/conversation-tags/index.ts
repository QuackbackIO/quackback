import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { labelBody } from '@/lib/server/domains/api/support-contract'

export const Route = createFileRoute('/api/v1/conversation-tags/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { labels } = await import('@/lib/server/domains/api/support-actions')
          return successResponse(await labels())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE_TAGS })
          const input = await readBoundedJson(request, labelBody, 256 * 1024)
          const { createLabel } = await import('@/lib/server/domains/api/support-actions')
          return createdResponse(await createLabel(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
