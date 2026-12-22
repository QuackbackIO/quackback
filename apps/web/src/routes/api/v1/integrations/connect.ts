import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { directConnection } from '@/lib/server/domains/api/provider-access-contract'

export const Route = createFileRoute('/api/v1/integrations/connect')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, directConnection, 256 * 1024)
          const { connectProvider } = await import('@/lib/server/domains/api/provider-access')
          return successResponse(await connectProvider(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
