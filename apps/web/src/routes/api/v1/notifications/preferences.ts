import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { preferencePatch } from '@/lib/server/domains/api/account-contract'

export const Route = createFileRoute('/api/v1/notifications/preferences')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          const { preferences } = await import('@/lib/server/domains/api/account')
          return successResponse(await preferences(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, preferencePatch, 256 * 1024)
          const { setPreferences } = await import('@/lib/server/domains/api/account')
          return successResponse(await setPreferences(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
