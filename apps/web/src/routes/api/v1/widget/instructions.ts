import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { successResponse } from '@/lib/server/domains/api/responses'
import { workspaceErrorResponse } from '@/lib/server/domains/api/workspace-response'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { instructionEmail } from '@/lib/server/domains/api/workspace-actions-contract'

export const Route = createFileRoute('/api/v1/widget/instructions')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:account')
          const input = await readBoundedJson(request, instructionEmail, 256 * 1024)
          const { emailInstructions } = await import('@/lib/server/domains/api/workspace-actions')
          return successResponse(await emailInstructions(auth, input))
        } catch (error) {
          return workspaceErrorResponse(error)
        }
      },
    },
  },
})
