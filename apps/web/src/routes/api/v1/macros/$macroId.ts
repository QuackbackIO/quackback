import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { macroPatch } from '@/lib/server/domains/api/macro-contract'

export const Route = createFileRoute('/api/v1/macros/$macroId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.CONVERSATION_REPLY])
          const { get } = await import('./-handlers')
          return successResponse(await get(params.macroId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const input = await readBoundedJson(request, macroPatch, 256 * 1024)
          const { edit } = await import('./-handlers')
          return successResponse(await edit(params.macroId, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_MANAGE })
          const { remove } = await import('./-handlers')
          return successResponse(await remove(params.macroId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
