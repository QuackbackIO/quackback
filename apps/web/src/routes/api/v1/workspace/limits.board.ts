import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { chooseBoard } from '@/lib/server/domains/api/limit-options-contract'

export const Route = createFileRoute('/api/v1/workspace/limits/board')({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.SETTINGS_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, chooseBoard, 256 * 1024)
          const { keepBoard } = await import('@/lib/server/domains/api/limit-options')
          return successResponse(await keepBoard(input))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
