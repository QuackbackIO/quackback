import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/invitations/$invitationId/resend')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.MEMBER_MANAGE })
          const { resendInvitation } = await import('@/lib/server/domains/api/invitations')
          return successResponse(await resendInvitation(auth, params.invitationId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
