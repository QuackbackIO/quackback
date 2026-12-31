import { createFileRoute } from '@tanstack/react-router'
import { assertApiPermissions, withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { reviewErrorResponse } from '@/lib/server/domains/api/review-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readPlanBody } from '@/lib/server/domains/api/review-contract'
import { websiteRequestSchema } from '@/lib/server/domains/api/website-contract'

export const Route = createFileRoute('/api/v1/imports/websites')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.HELP_CENTER_MANAGE])
          const input = await readPlanBody(request, websiteRequestSchema, 8192)
          const { stageWebsite } = await import('@/lib/server/domains/import/website/stage')
          return successResponse(await stageWebsite(auth, input))
        } catch (error) {
          return reviewErrorResponse(error)
        }
      },
    },
  },
})
