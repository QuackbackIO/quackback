import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/invitations/$invitationId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.MEMBER_MANAGE })
          const { cancelInvitation } = await import('@/lib/server/domains/api/invitations')
          return successResponse(await cancelInvitation(params.invitationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
