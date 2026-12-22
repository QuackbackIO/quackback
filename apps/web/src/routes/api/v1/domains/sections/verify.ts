import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sectionInput } from '@/lib/server/domains/api/domains-contract'

export const Route = createFileRoute('/api/v1/domains/sections/verify')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
          })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, sectionInput, 256 * 1024)
          const { verifySection } = await import('@/lib/server/domains/api/domains')
          return successResponse(await verifySection(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
