import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiPermissions } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { workflowWebhookSecret } from '@/lib/server/domains/api/workflows-contract'

export const Route = createFileRoute('/api/v1/workflows/webhook-secret')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.WORKFLOW_MANAGE })
          assertApiPermissions(auth, [PERMISSIONS.WEBHOOK_MANAGE])
          const input = await readBoundedJson(request, workflowWebhookSecret, 256 * 1024)
          const { getWorkflowWebhookSecretAction } =
            await import('@/lib/server/domains/api/workflows')
          return successResponse(await getWorkflowWebhookSecretAction(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
