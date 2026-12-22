import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { updateTeamBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/teams/$teamId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.TEAM_MANAGE])
          const { teamForApi } = await import('@/lib/server/domains/api/access')
          return successResponse(await teamForApi(params.teamId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TEAM_MANAGE })
          const input = await readBoundedJson(request, updateTeamBody, 256 * 1024)
          const { updateApiTeam } = await import('@/lib/server/domains/api/access')
          return successResponse(await updateApiTeam(params.teamId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TEAM_MANAGE })
          const { deleteApiTeam } = await import('@/lib/server/domains/api/access')
          return successResponse(await deleteApiTeam(params.teamId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
