import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { integrationChange, connection } from '@/lib/server/domains/api/integrations-contract'

export const Route = createFileRoute('/api/v1/integrations/$integrationId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.INTEGRATION_MANAGE])
          const { getInstallation } = await import('@/lib/server/domains/api/integrations')
          return successResponse(await getInstallation(params.integrationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, integrationChange, 256 * 1024)
          const { updateInstallation } = await import('@/lib/server/domains/api/integrations')
          return successResponse(
            await updateInstallation(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, connection, 256 * 1024)
          const { disconnect } = await import('@/lib/server/domains/api/integrations')
          return successResponse(
            await disconnect(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
