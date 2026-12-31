import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { groupOrder } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/groups/order')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const input = await readBoundedJson(request, groupOrder, 256 * 1024)
          const { orderGroups } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await orderGroups(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
