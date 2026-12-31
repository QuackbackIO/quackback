import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { agentStatus } from '@/lib/server/domains/api/thread-controls-contract'

export const Route = createFileRoute('/api/v1/inbox/availability')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiScope(auth, 'read:account')
          const { availability } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await availability(auth))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, agentStatus, 256 * 1024)
          const { setAvailability } = await import('@/lib/server/domains/api/thread-controls')
          return successResponse(await setAvailability(auth, input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
