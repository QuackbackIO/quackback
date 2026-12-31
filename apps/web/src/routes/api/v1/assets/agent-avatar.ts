import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, createdResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/assets/agent-avatar')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AI_CUSTOMER_MANAGE })
          assertApiScope(auth, 'write:settings')
          const { agentAvatar } = await import('@/lib/server/domains/api/assets')
          return createdResponse(await agentAvatar(request))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
