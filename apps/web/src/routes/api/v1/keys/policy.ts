import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { personalKeyPolicy } from '@/lib/server/domains/api/developers-contract'

export const Route = createFileRoute('/api/v1/keys/policy')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.API_KEY_MANAGE])
          const { keyPolicy } = await import('@/lib/server/domains/api/developers')
          return successResponse(await keyPolicy())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const input = await readBoundedJson(request, personalKeyPolicy, 256 * 1024)
          const { setKeyPolicy } = await import('@/lib/server/domains/api/developers')
          return successResponse(await setKeyPolicy(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
