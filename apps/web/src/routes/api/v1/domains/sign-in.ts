import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/domains/sign-in')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.AUTH_MANAGE])
          const { signInDomains } = await import('@/lib/server/domains/api/domains')
          return successResponse(await signInDomains(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
