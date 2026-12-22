import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowCreate } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.ROUTING_MANAGE])
          const { list } = await import('@/lib/server/domains/api/workflows')
          return successResponse(await list())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, workflowCreate, 256 * 1024)
          const { create } = await import('@/lib/server/domains/api/workflows')
          return createdResponse(await create(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
