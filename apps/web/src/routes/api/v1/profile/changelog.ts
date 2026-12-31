import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { ownChoice } from '@/lib/server/domains/api/subscribers-contract'

export const Route = createFileRoute('/api/v1/profile/changelog')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          const { myChangelog } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await myChangelog(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, ownChoice, 256 * 1024)
          const { chooseChangelog } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await chooseChangelog(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
