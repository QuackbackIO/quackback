import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { sendPortalInviteSchema } from '@/lib/server/domains/api/portal-contract'

export const Route = createFileRoute('/api/v1/portal/invitations')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { portalInvites } = await import('@/lib/server/domains/api/portal')
          const page = await portalInvites(new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, sendPortalInviteSchema, 256 * 1024)
          const { invite } = await import('@/lib/server/domains/api/portal')
          return successResponse(await invite(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
