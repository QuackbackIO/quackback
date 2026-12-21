import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowRun } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/$workflowId/run')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_REPLY })
          assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
          const input = await readBoundedJson(request, workflowRun, 256 * 1024)
          const { run } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await run(auth, params.workflowId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
