import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/ai/guidance/stats')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { guidanceStats } = await import('@/lib/server/domains/api/ai-library')
          return successResponse(await guidanceStats())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
