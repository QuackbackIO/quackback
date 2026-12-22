import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workflows/runnable')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.CONVERSATION_REPLY])
          const { listRunnableWorkflowsAction } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await listRunnableWorkflowsAction())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
