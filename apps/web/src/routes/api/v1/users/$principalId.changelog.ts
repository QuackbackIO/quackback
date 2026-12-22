import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { choice } from '@/lib/server/domains/api/subscribers-contract'

export const Route = createFileRoute('/api/v1/users/$principalId/changelog')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })
          const { changelogStatus } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await changelogStatus(params.principalId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.PEOPLE_VIEW])
          const input = await readBoundedJson(request, choice, 256 * 1024)
          const { changeChangelogStatus } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await changeChangelogStatus(params.principalId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
