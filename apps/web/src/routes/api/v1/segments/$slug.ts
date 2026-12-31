import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { segmentPatch } from '@/lib/server/domains/api/audience-contract'

export const Route = createFileRoute('/api/v1/segments/$slug')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_VIEW })
          const { get } = await import('@/lib/server/domains/api/audience')
          return successResponse(await get(params.slug))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_MANAGE })
          const input = await readBoundedJson(request, segmentPatch, 256 * 1024)
          const { update } = await import('@/lib/server/domains/api/audience')
          return successResponse(await update(auth, params.slug, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SEGMENT_MANAGE })
          const { remove } = await import('@/lib/server/domains/api/audience')
          return successResponse(await remove(auth, params.slug, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
