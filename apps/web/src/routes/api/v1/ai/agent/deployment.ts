import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { deploymentChange } from '@/lib/server/domains/api/ai-settings-contract'

export const Route = createFileRoute('/api/v1/ai/agent/deployment')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:feedback')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.AI_CUSTOMER_MANAGE])
          const { deployment } = await import('@/lib/server/domains/api/ai-settings')
          return successResponse(await deployment())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AI_CUSTOMER_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, deploymentChange, 256 * 1024)
          const { deploy } = await import('@/lib/server/domains/api/ai-settings')
          return successResponse(await deploy(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
