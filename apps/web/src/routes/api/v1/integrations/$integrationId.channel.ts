import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { channelSettings, channelRemoval } from '@/lib/server/domains/api/integrations-contract'

export const Route = createFileRoute('/api/v1/integrations/$integrationId/channel')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, channelSettings, 256 * 1024)
          const { setChannel } = await import('@/lib/server/domains/api/integrations')
          return successResponse(
            await setChannel(auth, params.integrationId, input, request.headers)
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
          const input = await readBoundedJson(request, channelRemoval, 256 * 1024)
          const { removeChannel } = await import('@/lib/server/domains/api/integrations')
          return successResponse(
            await removeChannel(auth, params.integrationId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
