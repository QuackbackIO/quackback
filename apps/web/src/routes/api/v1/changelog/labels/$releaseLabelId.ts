import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { changelogLabelPatch } from '@/lib/server/domains/api/publishing-contract'

export const Route = createFileRoute('/api/v1/changelog/labels/$releaseLabelId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, changelogLabelPatch, 256 * 1024)
          const { editLabel } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await editLabel(params.releaseLabelId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const { deleteLabel } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await deleteLabel(params.releaseLabelId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
