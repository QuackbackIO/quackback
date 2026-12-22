import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sectionHost } from '@/lib/server/domains/api/domains-contract'

export const Route = createFileRoute('/api/v1/domains/sections')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN])
          const { sections } = await import('@/lib/server/domains/api/domains')
          return successResponse(await sections())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
          })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, sectionHost, 256 * 1024)
          const { setSection } = await import('@/lib/server/domains/api/domains')
          return successResponse(await setSection(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
