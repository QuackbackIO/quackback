import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/segments/$slug/evaluate')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_MANAGE })
          const { evaluate } = await import('@/lib/server/domains/api/audience')
          return successResponse(await evaluate(params.slug))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
