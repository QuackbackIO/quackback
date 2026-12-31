import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { roadmapOrderBody } from '@/lib/server/domains/api/feedback-contract'

export const Route = createFileRoute('/api/v1/roadmaps/order')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.ROADMAP_MANAGE })
          const input = await readBoundedJson(request, roadmapOrderBody, 256 * 1024)
          const { orderRoadmaps } = await import('@/lib/server/domains/api/feedback-actions')
          return successResponse(await orderRoadmaps(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
