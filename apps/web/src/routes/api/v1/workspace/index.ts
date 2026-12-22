import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { workspaceErrorResponse } from '@/lib/server/domains/api/workspace-response'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workspace/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { overview } = await import('@/lib/server/domains/api/workspace-actions')
          return successResponse(await overview(request.headers))
        } catch (error) {
          return workspaceErrorResponse(error)
        }
      },
    },
  },
})
