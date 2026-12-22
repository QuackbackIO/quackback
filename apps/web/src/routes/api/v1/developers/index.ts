import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { developerPatch } from '@/lib/server/domains/api/developers-contract'

export const Route = createFileRoute('/api/v1/developers/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { developerConfig } = await import('@/lib/server/domains/api/developers')
          return successResponse(await developerConfig())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, developerPatch, 256 * 1024)
          const { updateDeveloper } = await import('@/lib/server/domains/api/developers')
          return successResponse(await updateDeveloper(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
