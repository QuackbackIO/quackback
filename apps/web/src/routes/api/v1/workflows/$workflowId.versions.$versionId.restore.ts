import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { readOptionalJson } from '@/lib/server/domains/api/bounded-json'
import { workflowRestore } from '@/lib/server/domains/api/workflows-contract'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/workflows/$workflowId/versions/$versionId/restore')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readOptionalJson(request, workflowRestore, 4096)
          const { restore } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await restore(auth, params.workflowId, params.versionId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
