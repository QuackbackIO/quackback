import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { chooseMembers } from '@/lib/server/domains/api/limit-options-contract'

export const Route = createFileRoute('/api/v1/workspace/limits/seats')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.MEMBER_MANAGE })
          const input = await readBoundedJson(request, chooseMembers, 256 * 1024)
          const { keepSeats } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await keepSeats(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
