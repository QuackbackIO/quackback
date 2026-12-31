import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { chooseComponents } from '@/lib/server/domains/api/limit-options-contract'

export const Route = createFileRoute('/api/v1/workspace/limits/components')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, chooseComponents, 256 * 1024)
          const { keepComponents } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await keepComponents(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
