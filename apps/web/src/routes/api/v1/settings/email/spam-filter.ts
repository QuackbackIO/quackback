import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { spamFilterUpdate } from '@/lib/server/domains/api/spam-filter-contract'

export const Route = createFileRoute('/api/v1/settings/email/spam-filter')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:chat')
          assertApiScope(auth, 'read:access')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.SETTINGS_MANAGE])
          const { readSpamFilter } = await import('@/lib/server/domains/api/spam-filter')
          return successResponse(await readSpamFilter())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:chat')
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, spamFilterUpdate, 256 * 1024)
          const { setSpamFilter } = await import('@/lib/server/domains/api/spam-filter')
          return successResponse(await setSpamFilter(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
