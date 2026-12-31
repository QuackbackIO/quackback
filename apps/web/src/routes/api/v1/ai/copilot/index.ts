import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { copilotSettings } from '@/lib/server/domains/api/ai-settings-contract'

export const Route = createFileRoute('/api/v1/ai/copilot/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiScope(auth, 'read:feedback')
          assertApiReadAccess(auth, 'read:settings', [PERMISSIONS.AI_TEAMMATE_MANAGE])
          const { readCopilot } = await import('@/lib/server/domains/api/ai-settings')
          return successResponse(await readCopilot())
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PATCH: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.AI_TEAMMATE_MANAGE })
          assertApiScope(auth, 'write:settings')
          const input = await readBoundedJson(request, copilotSettings, 256 * 1024)
          const { configureCopilot } = await import('@/lib/server/domains/api/ai-settings')
          return successResponse(await configureCopilot(auth, input, request.headers))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
