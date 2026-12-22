import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createRoleBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/roles/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.MEMBER_VIEW])
          const { rolesForApi } = await import('@/lib/server/domains/api/access')
          return successResponse(await rolesForApi())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.ROLE_MANAGE })
          const input = await readBoundedJson(request, createRoleBody, 256 * 1024)
          const { createApiRole } = await import('@/lib/server/domains/api/access')
          return createdResponse(await createApiRole(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
