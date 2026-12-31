import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { teamMembersBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/teams/$teamId/members')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.TEAM_MANAGE])
          const { teamMembersForApi } = await import('@/lib/server/domains/api/access')
          return successResponse(await teamMembersForApi(params.teamId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.TEAM_MANAGE })
          const input = await readBoundedJson(request, teamMembersBody, 256 * 1024)
          const { replaceApiMembers } = await import('@/lib/server/domains/api/access')
          return successResponse(await replaceApiMembers(params.teamId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
