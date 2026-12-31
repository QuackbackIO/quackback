import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { integrationStart } from '@/lib/server/domains/api/integrations-contract'

export const Route = createFileRoute('/api/v1/integrations/authorize')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.INTEGRATION_MANAGE })
          assertApiScope(auth, 'write:settings')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, integrationStart, 256 * 1024)
          const { authorizeProvider } = await import('@/lib/server/domains/api/integrations')
          return successResponse(await authorizeProvider(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
