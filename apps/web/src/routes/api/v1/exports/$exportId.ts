import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/exports/$exportId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:exports')
          const { exportDetails } = await import('@/lib/server/domains/api/exports')
          return successResponse(await exportDetails(auth, params.exportId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
