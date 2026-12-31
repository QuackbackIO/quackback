import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/help-center/articles/$articleId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })
          const { recoverArticle } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await recoverArticle(params.articleId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
