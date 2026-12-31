import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth, assertApiReadAccess, assertApiScope } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { readBoundedJson } from '@/lib/server/domains/api/bounded-json'
import { boardPolicyBody } from '@/lib/server/domains/api/board-policy-contract'

export const Route = createFileRoute('/api/v1/boards/$boardId/access')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertApiReadAccess(auth, 'read:access', [PERMISSIONS.BOARD_MANAGE])
          const { readBoardPolicy } = await import('@/lib/server/domains/api/board-policy')
          return successResponse(await readBoardPolicy(params.boardId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.BOARD_MANAGE })
          assertApiScope(auth, 'write:access')
          const input = await readBoundedJson(request, boardPolicyBody, 256 * 1024)
          const { changeBoardPolicy } = await import('@/lib/server/domains/api/board-policy')
          return successResponse(
            await changeBoardPolicy(auth, params.boardId, input, request.headers)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
