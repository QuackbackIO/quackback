import { createFileRoute } from '@tanstack/react-router'
import {
  withApiKeyAuth,
  assertApiReadAccess,
  assertApiScope,
  assertApiWriteAccess,
} from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { connectorChange } from '@/lib/server/domains/api/ai-connectors-contract'

export const Route = createFileRoute('/api/v1/ai/connectors/$connectorId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:feedback', [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { getConnector } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(await getConnector(params.connectorId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, connectorChange, 256 * 1024)
          const { changeConnector } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(
            await changeConnector(auth, params.connectorId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { remove } = await import('@/lib/server/domains/api/ai-connectors')
          return successResponse(await remove(auth, params.connectorId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
