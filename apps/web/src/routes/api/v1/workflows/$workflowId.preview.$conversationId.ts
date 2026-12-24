import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiPermissions,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workflows/$workflowId/preview/$conversationId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.ROUTING_MANAGE])
          const { preview } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await preview(auth, params.workflowId, params.conversationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
