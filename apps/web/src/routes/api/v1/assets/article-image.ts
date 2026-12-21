import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, createdResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/assets/article-image')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })
          const { articleImage } = await import('@/lib/server/domains/api/assets')
          return createdResponse(await articleImage(request))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
