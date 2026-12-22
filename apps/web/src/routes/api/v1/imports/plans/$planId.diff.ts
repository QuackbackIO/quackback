import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { reviewErrorResponse } from '@/lib/server/domains/api/review-response'
import { successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/imports/plans/$planId/diff')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.HELP_CENTER_MANAGE])
          const { draftDifference } = await import('@/lib/server/domains/import/review-service')
          return successResponse(await draftDifference(auth, params.planId, new URL(request.url)))
        } catch (error) {
          return reviewErrorResponse(error)
        }
      },
    },
  },
})
