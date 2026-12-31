import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { importSubscribers } from '@/lib/server/domains/api/subscribers-contract'

export const Route = createFileRoute('/api/v1/changelog/subscribers/import')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const input = await readBoundedJson(request, importSubscribers, 2 * 1024 * 1024)
          const { importChangelog } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await importChangelog(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
