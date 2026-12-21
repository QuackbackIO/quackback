import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowOrder } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/order')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, workflowOrder, 256 * 1024)
          const { reorder } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await reorder(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
