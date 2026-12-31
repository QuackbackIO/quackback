import { createFileRoute } from '@tanstack/react-router'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { successResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { parseListCursor, parseLimit } from '@/lib/server/domains/api/request'
import { parseOptionalTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { serializeConversation } from './-serialize'
import { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'
import { CONVERSATION_STATUSES, CONVERSATION_PRIORITIES } from '@/lib/shared/db-types'
import type { PrincipalId, CompanyId } from '@quackback/ids'

export const Route = createFileRoute('/api/v1/conversations/')({
  server: {
    handlers: {
      /** GET /api/v1/conversations — list conversations (team API key). */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CONVERSATION_VIEW })

          const url = new URL(request.url)
          const { cursor, strictCursor } = parseListCursor(url, 'conversation')
          const limit = parseLimit(url)
          const status = z
            .enum(CONVERSATION_STATUSES)
            .optional()
            .safeParse(url.searchParams.get('status') ?? undefined)
          const priority = z
            .enum(CONVERSATION_PRIORITIES)
            .optional()
            .safeParse(url.searchParams.get('priority') ?? undefined)
          if (!status.success || !priority.success)
            throw new ValidationError(
              'VALIDATION_ERROR',
              'Invalid conversation status or priority.'
            )
          const assignedAgentPrincipalId = parseOptionalTypeId<PrincipalId>(
            url.searchParams.get('assignedAgentPrincipalId'),
            'principal',
            'assignedAgentPrincipalId'
          )
          const visitorPrincipalId = parseOptionalTypeId<PrincipalId>(
            url.searchParams.get('visitorPrincipalId'),
            'principal',
            'visitorPrincipalId'
          )
          const companyId = parseOptionalTypeId<CompanyId>(
            url.searchParams.get('companyId'),
            'company',
            'companyId'
          )

          // A personal key lists only what its creator can see
          // (conversationFilter follows the actor's scopePrincipalId).
          const actor = serviceActorFromApiAuth(auth)

          const { listConversationsForAgent } =
            await import('@/lib/server/domains/conversation/conversation.query')
          const result = await listConversationsForAgent(
            {
              status: status.data,
              priority: priority.data,
              strictCursor,
              assignedAgentPrincipalId,
              visitorPrincipalId,
              companyId,
              before: cursor,
              limit,
            },
            actor
          )

          return successResponse(result.conversations.map(serializeConversation), {
            pagination: { cursor: result.nextCursor, hasMore: result.hasMore },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
