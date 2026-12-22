import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/analytics/attributes')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.ANALYTICS_VIEW })
          assertApiScope(auth, 'read:chat')
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const { attributes } = await import('@/lib/server/domains/api/analytics')
          return successResponse(await attributes(auth, new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
