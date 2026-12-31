import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { singleSubscriber } from '@/lib/server/domains/api/subscribers-contract'

export const Route = createFileRoute('/api/v1/status/subscribers/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:feedback', [PERMISSIONS.STATUS_PAGE_MANAGE])
          const { statusSubscribers } = await import('@/lib/server/domains/api/subscribers')
          const page = await statusSubscribers(new URL(request.url))
          return successResponse(page.data, { pagination: page.pagination })
        } catch (error) {
          return handleDomainError(error)
        }
      },
      POST: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
          const input = await readBoundedJson(request, singleSubscriber, 2 * 1024 * 1024)
          const { addStatus } = await import('@/lib/server/domains/api/subscribers')
          return successResponse(await addStatus(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
