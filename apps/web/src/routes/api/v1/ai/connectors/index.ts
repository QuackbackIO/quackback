import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiScope,
  assertApiWriteAccess,
} from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { connectorAdd } from '@/lib/server/domains/api/ai-connectors-contract'

export const Route = createFileRoute('/api/v1/ai/connectors/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:feedback', [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { listConnectors } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(await listConnectors())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, connectorAdd, 256 * 1024)
          const { registerConnector } = await import('@/lib/server/domains/api/ai-connectors')
          return createdResponse(await registerConnector(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
