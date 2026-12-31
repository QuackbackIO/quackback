import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { workspaceErrorResponse } from '@/lib/server/domains/api/workspace-response'
import { reviewErrorResponse } from '@/lib/server/domains/api/review-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readPlanBody, applyInputSchema } from '@/lib/server/domains/api/review-contract'

export const Route = createFileRoute('/api/v1/imports/runs/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { history } = await import('@/lib/server/domains/api/workspace-actions')
          const page = await history(auth, new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return workspaceErrorResponse(error)
        }
      },

      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = await readPlanBody(request, applyInputSchema, 2048)
          const { applyImport } = await import('@/lib/server/domains/import/review-service')
          return successResponse(await applyImport(auth, input))
        } catch (error) {
          return reviewErrorResponse(error)
        }
      },
    },
  },
})
