import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'
import {
  errorResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workspace/owned')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { siblings } = await import('@/lib/server/domains/api/workspace-actions')
          return successResponse(await siblings(auth))
        } catch (error) {
          if (error instanceof ControlPlaneUnavailableError)
            return errorResponse(
              'CLOUD_UNAVAILABLE',
              'Could not list your Cloud workspaces. Try again later.',
              503
            )
          return handleDomainError(error)
        }
      },
    },
  },
})
