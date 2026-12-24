import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { pageToggle } from '@/lib/server/domains/api/ai-web-contract'

export const Route = createFileRoute('/api/v1/ai/pages/$webPageId/enabled')({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, pageToggle, 256 * 1024)
          const { togglePage } = await import('@/lib/server/domains/api/ai-web')
          return successResponse(await togglePage(auth, params.webPageId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
