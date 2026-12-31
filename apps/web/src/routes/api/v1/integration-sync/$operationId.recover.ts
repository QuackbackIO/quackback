import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { syncRecovery } from '@/lib/server/domains/api/integration-sync-contract'

export const Route = createFileRoute('/api/v1/integration-sync/$operationId/recover')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, syncRecovery, 256 * 1024)
          const { recoverOperation } = await import('@/lib/server/domains/api/integration-sync')
          return successResponse(await recoverOperation(auth, params.operationId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
