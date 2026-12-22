import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { translationStatus } from '@/lib/server/domains/api/publishing-contract'

export const Route = createFileRoute('/api/v1/changelog/$entryId/translations/$locale/status')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, translationStatus, 256 * 1024)
          const { entryStatus } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await entryStatus(params.entryId, params.locale, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
