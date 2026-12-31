import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workflows/$workflowId/versions')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.ROUTING_MANAGE])
          const { versions } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await versions(params.workflowId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
