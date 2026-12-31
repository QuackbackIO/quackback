import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/suggestions/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          const { suggestions } = await import('@/lib/server/domains/api/post-review')
          const page = await suggestions(new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
