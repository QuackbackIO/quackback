import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/segments/actions/evaluate-all')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_MANAGE })
          const { evaluateAllDynamicSegments } = await import('@/lib/server/domains/api/audience')
          return successResponse(await evaluateAllDynamicSegments())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
