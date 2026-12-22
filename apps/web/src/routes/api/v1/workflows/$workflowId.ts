import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowPatch } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/$workflowId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:settings')
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.ROUTING_MANAGE])
          const { get } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await get(params.workflowId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, workflowPatch, 256 * 1024)
          const { edit } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await edit(auth, params.workflowId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const { remove } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await remove(params.workflowId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
