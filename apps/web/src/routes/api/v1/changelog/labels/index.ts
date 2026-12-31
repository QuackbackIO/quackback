import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { changelogLabelCreate } from '@/lib/server/domains/api/publishing-contract'

export const Route = createFileRoute('/api/v1/changelog/labels/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
          const { releaseLabels } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await releaseLabels())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, changelogLabelCreate, 256 * 1024)
          const { createLabel } = await import('@/lib/server/domains/api/publishing')
          return createdResponse(await createLabel(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
