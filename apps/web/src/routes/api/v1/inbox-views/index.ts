import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createInboxView } from '@/lib/server/domains/api/inbox-contract'

export const Route = createFileRoute('/api/v1/inbox-views/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { inboxViews } = await import('@/lib/server/domains/api/inbox')
          return successResponse(await inboxViews(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_MANAGE_VIEWS,
          })
          const input = await readBoundedJson(request, createInboxView, 256 * 1024)
          const { newInboxView } = await import('@/lib/server/domains/api/inbox')
          return createdResponse(await newInboxView(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
