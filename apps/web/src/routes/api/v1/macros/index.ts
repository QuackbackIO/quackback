import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import {
  handleDomainError,
  successResponse,
  createdResponse,
} from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { createMacroSchema } from '@/lib/server/domains/api/macro-contract'

export const Route = createFileRoute('/api/v1/macros/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:chat', [PERMISSIONS.CONVERSATION_REPLY])
          const { list } = await import('./-handlers')
          return successResponse(await list(new URL(request.url)))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_MANAGE,
          })
          const input = await readBoundedJson(request, createMacroSchema, 256 * 1024)
          const { create } = await import('./-handlers')
          return createdResponse(await create(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
