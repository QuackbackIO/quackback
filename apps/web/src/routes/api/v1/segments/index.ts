import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { segmentCreate } from '@/lib/server/domains/api/audience-contract'

export const Route = createFileRoute('/api/v1/segments/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_VIEW })
          const { listSegments } = await import('@/lib/server/domains/api/audience')
          return successResponse(await listSegments())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_MANAGE })
          const input = await readBoundedJson(request, segmentCreate, 256 * 1024)
          const { create } = await import('@/lib/server/domains/api/audience')
          return createdResponse(await create(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
