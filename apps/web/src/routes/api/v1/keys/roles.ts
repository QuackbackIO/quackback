import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/keys/roles')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.API_KEY_MANAGE])
          const { keyRoles } = await import('@/lib/server/domains/api/keys')
          return successResponse(await keyRoles(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
