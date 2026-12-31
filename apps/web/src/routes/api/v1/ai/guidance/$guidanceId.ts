import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiWriteAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { patchGuidance } from '@/lib/server/domains/api/ai-library-contract'

export const Route = createFileRoute('/api/v1/ai/guidance/$guidanceId')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const input = await readBoundedJson(request, patchGuidance, 256 * 1024)
          const { editGuidance } = await import('@/lib/server/domains/api/ai-library')
          return successResponse(
            await editGuidance(auth, params.guidanceId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiWriteAccess(auth, [
            PERMISSIONS.AI_CUSTOMER_MANAGE,
            PERMISSIONS.AI_TEAMMATE_MANAGE,
          ])
          const { removeGuidance } = await import('@/lib/server/domains/api/ai-library')
          return successResponse(await removeGuidance(auth, params.guidanceId, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
