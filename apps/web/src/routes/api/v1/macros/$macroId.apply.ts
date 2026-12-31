import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { macroTarget } from '@/lib/server/domains/api/macro-contract'

export const Route = createFileRoute('/api/v1/macros/$macroId/apply')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_REPLY })
          const input = await readBoundedJson(request, macroTarget, 256 * 1024)
          const { apply } = await import('./-handlers')
          return successResponse(await apply(auth, params.macroId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
