import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/portal/invitations/$invitationId/resend')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const { resendInvite } = await import('@/lib/server/domains/api/portal')
          return successResponse(await resendInvite(auth, params.invitationId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
