import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  createdResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { serializeTicketMessage } from './-serialize'
import { messageContentSchema, markdownToSanitizedJson } from './-validation'
import { writeAttachmentsSchema } from '../-write-validation'
import type { TicketId, PrincipalId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'

const bodySchema = z.object({
  content: messageContentSchema,
  attachments: writeAttachmentsSchema.optional(),
  requesterPrincipalId: z.string().optional(),
})

export const Route = createFileRoute('/api/v1/tickets/$ticketId/requester-messages')({
  server: {
    handlers: {
      /** POST /api/v1/tickets/:id/requester-messages — add a message the
       *  ticket's requester wrote elsewhere, as that requester. */
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SEND_ON_BEHALF,
          })
          const ticketId = parseTypeId<TicketId>(params.ticketId, 'ticket', 'ticket ID')

          const parsed = bodySchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const expected = parsed.data.requesterPrincipalId
            ? parseTypeId<PrincipalId>(
                parsed.data.requesterPrincipalId,
                'principal',
                'requester principal ID'
              )
            : undefined

          const { sendRelayedRequesterMessage } =
            await import('@/lib/server/domains/tickets/relayed-requester-message')
          const message = await sendRelayedRequesterMessage(
            serviceActorFromApiAuth(auth),
            {
              ticketId,
              expectedRequesterPrincipalId: expected,
              content: parsed.data.content,
              contentJson: markdownToSanitizedJson(parsed.data.content),
              attachments: parsed.data.attachments as ConversationAttachment[] | undefined,
            },
            { apiKeyId: auth.apiKey.id, principalId: auth.principalId }
          )

          return createdResponse(serializeTicketMessage(message))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
