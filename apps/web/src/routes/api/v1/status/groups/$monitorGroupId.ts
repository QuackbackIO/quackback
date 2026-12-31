import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { groupPatch } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/groups/$monitorGroupId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const input = await readBoundedJson(request, groupPatch, 256 * 1024)
          const { editGroup } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await editGroup(params.monitorGroupId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const { removeGroup } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await removeGroup(params.monitorGroupId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
