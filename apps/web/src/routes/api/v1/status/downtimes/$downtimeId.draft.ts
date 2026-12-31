import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { draftPatch } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/draft')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
          const input = await readBoundedJson(request, draftPatch, 256 * 1024)
          const { updateDraft } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await updateDraft(params.downtimeId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
