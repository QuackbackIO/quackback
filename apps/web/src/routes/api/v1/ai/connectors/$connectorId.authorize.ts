import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/ai/connectors/$connectorId/authorize')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { startConsent } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(await startConsent(auth, params.connectorId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
