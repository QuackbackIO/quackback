import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { connectorToken } from '@/lib/server/domains/api/ai-connectors-contract'

export const Route = createFileRoute('/api/v1/ai/connectors/$connectorId/token')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, connectorToken, 256 * 1024)
          const { setToken } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(await setToken(auth, params.connectorId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
