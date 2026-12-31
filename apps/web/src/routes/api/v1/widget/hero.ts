import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  createdResponse,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/widget/hero')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const { setHero } = await import('@/lib/server/domains/api/assets')
          return createdResponse(await setHero(request))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const { clearHero } = await import('@/lib/server/domains/api/assets')
          return successResponse(await clearHero())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
