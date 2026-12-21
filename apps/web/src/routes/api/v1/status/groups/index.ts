import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { groupCreate } from '@/lib/server/domains/api/status-admin-contract'

export const Route = createFileRoute('/api/v1/status/groups/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.STATUS_PAGE_MANAGE])
          const { monitorGroups } = await import('@/lib/server/domains/api/status-admin')
          return successResponse(await monitorGroups())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const input = await readBoundedJson(request, groupCreate, 256 * 1024)
          const { addGroup } = await import('@/lib/server/domains/api/status-admin')
          return createdResponse(await addGroup(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
