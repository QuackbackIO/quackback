import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { appearanceChange } from '@/lib/server/domains/api/portal-contract'

export const Route = createFileRoute('/api/v1/portal/appearance')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_BRANDING])
          const { appearance } = await import('@/lib/server/domains/api/portal')
          return successResponse(await appearance(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_BRANDING })
          const input = await readBoundedJson(request, appearanceChange, 256 * 1024)
          const { publish } = await import('@/lib/server/domains/api/portal')
          return successResponse(await publish(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
