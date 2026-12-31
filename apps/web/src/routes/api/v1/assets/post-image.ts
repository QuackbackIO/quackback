import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, createdResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/assets/post-image')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.POST_CREATE })
          const { postImage } = await import('@/lib/server/domains/api/assets')
          return createdResponse(await postImage(request))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
