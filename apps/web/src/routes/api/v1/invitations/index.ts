import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { inviteTeamMemberBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/invitations/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.MEMBER_MANAGE])
          const { pendingInvitations } = await import('@/lib/server/domains/api/invitations')
          return successResponse(await pendingInvitations())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.MEMBER_MANAGE })
          const input = await readBoundedJson(request, inviteTeamMemberBody, 256 * 1024)
          const { inviteTeamMember } = await import('@/lib/server/domains/api/invitations')
          return createdResponse(await inviteTeamMember(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
