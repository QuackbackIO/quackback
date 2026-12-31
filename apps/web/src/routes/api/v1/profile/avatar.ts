import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  createdResponse,
  successResponse,
} from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/profile/avatar')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const { setAvatar } = await import('@/lib/server/domains/api/assets')
          return createdResponse(await setAvatar(auth, request))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const { clearAvatar } = await import('@/lib/server/domains/api/assets')
          return successResponse(await clearAvatar(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
