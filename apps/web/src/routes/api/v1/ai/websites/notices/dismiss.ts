import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { noticeChoice } from '@/lib/server/domains/api/ai-web-contract'

export const Route = createFileRoute('/api/v1/ai/websites/notices/dismiss')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, noticeChoice, 256 * 1024)
          const { dismissNotice } = await import('@/lib/server/domains/api/ai-web')
          return successResponse(await dismissNotice(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
