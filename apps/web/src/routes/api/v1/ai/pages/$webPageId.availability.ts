import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { changeAvailability } from '@/lib/server/domains/api/ai-web-contract'

export const Route = createFileRoute('/api/v1/ai/pages/$webPageId/availability')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, changeAvailability, 256 * 1024)
          const { pageSharing } = await import('@/lib/server/domains/api/ai-web')
          return successResponse(await pageSharing(auth, params.webPageId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
