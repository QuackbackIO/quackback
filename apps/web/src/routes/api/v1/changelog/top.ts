import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/changelog/top')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
          const { top } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await top(new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
