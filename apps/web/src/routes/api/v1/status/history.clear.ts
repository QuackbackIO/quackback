import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { resetHistory } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/history/clear')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, resetHistory, 256 * 1024)
          const { clearHistory } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await clearHistory(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
