import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/exports/$exportId/download')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:exports')
          const { downloadExport } = await import('@/lib/server/domains/api/exports')
          return await downloadExport(auth, params.exportId, request.headers)
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
