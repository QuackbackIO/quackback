import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { keyRename } from '@/lib/server/domains/api/key-contract'

export const Route = createFileRoute('/api/v1/keys/$keyId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.API_KEY_MANAGE])
          const { keyInfo } = await import('@/lib/server/domains/api/keys')
          return successResponse(await keyInfo(params.keyId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const input = await readBoundedJson(request, keyRename, 256 * 1024)
          const { rename } = await import('@/lib/server/domains/api/keys')
          return successResponse(await rename(auth, params.keyId, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const { revoke } = await import('@/lib/server/domains/api/keys')
          return successResponse(await revoke(auth, params.keyId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
