import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/help-center/articles/$articleId/translations')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })
          const { translations } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await translations(params.articleId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
