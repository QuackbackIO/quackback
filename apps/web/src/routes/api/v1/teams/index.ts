import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createTeamBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/teams/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.TEAM_MANAGE])
          const { teamsForApi } = await import('@/lib/server/domains/api/access')
          return successResponse(await teamsForApi())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TEAM_MANAGE })
          const input = await readBoundedJson(request, createTeamBody, 256 * 1024)
          const { createApiTeam } = await import('@/lib/server/domains/api/access')
          return createdResponse(await createApiTeam(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
