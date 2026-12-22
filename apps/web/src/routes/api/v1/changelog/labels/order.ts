import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { labelOrder } from '@/lib/server/domains/api/publishing-contract'

export const Route = createFileRoute('/api/v1/changelog/labels/order')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, labelOrder, 256 * 1024)
          const { orderLabels } = await import('@/lib/server/domains/api/publishing')
          return successResponse(await orderLabels(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
