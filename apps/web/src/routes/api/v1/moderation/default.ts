import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { moderationDefaultSchema } from '@/lib/server/domains/api/portal-contract'

export const Route = createFileRoute('/api/v1/moderation/default')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.SETTINGS_MODERATION])
          const { getModeration } = await import('@/lib/server/domains/api/portal')
          return successResponse(await getModeration())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.SETTINGS_MODERATION,
          })
          const input = await readBoundedJson(request, moderationDefaultSchema, 256 * 1024)
          const { setModeration } = await import('@/lib/server/domains/api/portal')
          return successResponse(await setModeration(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
