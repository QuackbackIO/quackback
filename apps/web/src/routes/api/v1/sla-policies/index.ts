import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { slaCreate } from '@/lib/server/domains/api/sla-contract'

export const Route = createFileRoute('/api/v1/sla-policies/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.SLA_MANAGE])
          const { listSlaPoliciesAction } = await import('@/lib/server/domains/api/sla')
          return successResponse(await listSlaPoliciesAction())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SLA_MANAGE })
          const input = await readBoundedJson(request, slaCreate, 256 * 1024)
          const { createSlaPolicyAction } = await import('@/lib/server/domains/api/sla')
          return createdResponse(await createSlaPolicyAction(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
