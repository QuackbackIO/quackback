import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { reviewErrorResponse } from '@/lib/server/domains/api/review-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { ImportRunId } from '@quackback/ids'
import { parseTypeId } from '@/lib/server/domains/api/validation'

export const Route = createFileRoute('/api/v1/imports/runs/$runId/report')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          const input = parseTypeId<ImportRunId>(params.runId, 'import_run', 'import ID')
          const { verifyImport } = await import('@/lib/server/domains/import/review-service')
          return successResponse(await verifyImport(auth, input))
        } catch (error) {
          return reviewErrorResponse(error)
        }
      },
    },
  },
})
