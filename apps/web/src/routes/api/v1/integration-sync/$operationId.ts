import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/integration-sync/$operationId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.INTEGRATION_MANAGE])
          const { inspectOperation } = await import('@/lib/server/domains/api/integration-sync')
          return successResponse(await inspectOperation(auth, params.operationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
