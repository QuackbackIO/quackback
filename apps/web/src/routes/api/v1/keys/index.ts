import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { keyCreate } from '@/lib/server/domains/api/key-contract'

export const Route = createFileRoute('/api/v1/keys/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.API_KEY_MANAGE])
          const { managedKeys } = await import('@/lib/server/domains/api/keys')
          return successResponse(await managedKeys(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.API_KEY_MANAGE })
          const input = await readBoundedJson(request, keyCreate, 256 * 1024)
          const { issue } = await import('@/lib/server/domains/api/keys')
          return createdResponse(await issue(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
