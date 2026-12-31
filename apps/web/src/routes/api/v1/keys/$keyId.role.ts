import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { keyRole } from '@/lib/server/domains/api/key-contract'

export const Route = createFileRoute('/api/v1/keys/$keyId/role')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const input = await readBoundedJson(request, keyRole, 256 * 1024)
          const { changeRole } = await import('@/lib/server/domains/api/keys')
          return successResponse(await changeRole(auth, params.keyId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
