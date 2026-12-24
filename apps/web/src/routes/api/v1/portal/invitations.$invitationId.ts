import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/portal/invitations/$invitationId')({
  server: {
    handlers: {
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const { cancelInvite } = await import('@/lib/server/domains/api/portal')
          return successResponse(await cancelInvite(auth, params.invitationId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
