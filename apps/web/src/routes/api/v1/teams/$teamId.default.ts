import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/teams/$teamId/default')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TEAM_MANAGE })
          const { defaultApiTeam } = await import('@/lib/server/domains/api/access')
          return successResponse(await defaultApiTeam(params.teamId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
