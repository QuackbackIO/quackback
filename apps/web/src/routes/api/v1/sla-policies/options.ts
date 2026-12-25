import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const Route = createFileRoute('/api/v1/sla-policies/options')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })
          const { listSlaPolicyOptionsAction } = await import('@/lib/server/domains/api/sla')
          return successResponse(await listSlaPolicyOptionsAction())
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
