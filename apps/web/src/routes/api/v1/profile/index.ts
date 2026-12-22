import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { profilePatch } from '@/lib/server/domains/api/account-contract'

export const Route = createFileRoute('/api/v1/profile/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:account')
          const { profile } = await import('@/lib/server/domains/api/account')
          return successResponse(await profile(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, profilePatch, 256 * 1024)
          const { updateProfile } = await import('@/lib/server/domains/api/account')
          return successResponse(await updateProfile(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
