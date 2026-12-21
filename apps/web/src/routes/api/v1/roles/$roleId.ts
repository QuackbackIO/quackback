import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { updateRoleBody, deleteRoleBody } from '@/lib/server/domains/api/access-contract'

export const Route = createFileRoute('/api/v1/roles/$roleId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.MEMBER_VIEW])
          const { roleForApi } = await import('@/lib/server/domains/api/access')
          return successResponse(await roleForApi(params.roleId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.ROLE_MANAGE })
          const input = await readBoundedJson(request, updateRoleBody, 256 * 1024)
          const { updateApiRole } = await import('@/lib/server/domains/api/access')
          return successResponse(await updateApiRole(auth, params.roleId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.ROLE_MANAGE })
          const input = await readBoundedJson(request, deleteRoleBody, 256 * 1024)
          const { deleteApiRole } = await import('@/lib/server/domains/api/access')
          return successResponse(await deleteApiRole(auth, params.roleId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
