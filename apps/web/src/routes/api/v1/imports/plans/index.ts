import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { reviewErrorResponse } from '@/lib/server/domains/api/review-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readPlanBody, planInputSchema } from '@/lib/server/domains/api/review-contract'

export const Route = createFileRoute('/api/v1/imports/plans/')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readPlanBody(request, planInputSchema)
          const { stageImport } = await import('@/lib/server/domains/import/review-service')
          return successResponse(await stageImport(auth, input))
        } catch (error) {
          return reviewErrorResponse(error)
        }
      },
    },
  },
})
