import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { chooseDomains } from '@/lib/server/domains/api/limit-options-contract'

export const Route = createFileRoute('/api/v1/billing/limits/domains')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.BILLING_MANAGE })
          const input = await readBoundedJson(request, chooseDomains, 256 * 1024)
          const { keepDomains } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await keepDomains(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
