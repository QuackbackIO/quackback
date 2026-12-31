import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/widget/pair')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const { pairWidget } = await import('@/lib/server/domains/api/developers')
          return successResponse(await pairWidget())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
