import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/changelog/shipped')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.POST_VIEW_PRIVATE])
          const { shipped } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await shipped(new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
