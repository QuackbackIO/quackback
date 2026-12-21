import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { exportRequest } from '@/lib/server/domains/api/export-contract'

export const Route = createFileRoute('/api/v1/exports/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:exports')
          const { recentExports } = await import('@/lib/server/domains/api/exports')
          return successResponse(await recentExports(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'write:exports')
          const input = await readBoundedJson(request, exportRequest, 256 * 1024)
          const { startExport } = await import('@/lib/server/domains/api/exports')
          return createdResponse(await startExport(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
