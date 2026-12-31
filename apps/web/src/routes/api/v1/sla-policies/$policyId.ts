import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { slaPatch } from '@/lib/server/domains/api/sla-contract'

export const Route = createFileRoute('/api/v1/sla-policies/$policyId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.SLA_MANAGE])
          const { getPolicy } = await import('@/lib/server/domains/api/sla')
          return successResponse(await getPolicy(params.policyId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SLA_MANAGE })
          const input = await readBoundedJson(request, slaPatch, 256 * 1024)
          const { editPolicy } = await import('@/lib/server/domains/api/sla')
          return successResponse(await editPolicy(params.policyId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SLA_MANAGE })
          const { archivePolicy } = await import('@/lib/server/domains/api/sla')
          return successResponse(await archivePolicy(params.policyId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
