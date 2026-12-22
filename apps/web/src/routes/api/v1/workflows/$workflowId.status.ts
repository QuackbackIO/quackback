import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowStatus } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/$workflowId/status')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, workflowStatus, 256 * 1024)
          const { status } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await status(auth, params.workflowId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
