import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/members/seats')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.MEMBER_VIEW])
          const { seats } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await seats())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
