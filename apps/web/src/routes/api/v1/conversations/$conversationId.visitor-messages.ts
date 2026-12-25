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
import { serializeMessage } from './-serialize'
import { messageContentSchema, markdownToSanitizedJson } from './-validation'
import { writeAttachmentsSchema } from '../-write-validation'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'

const bodySchema = z.object({
  content: messageContentSchema,
  attachments: writeAttachmentsSchema.optional(),
  visitorPrincipalId: z.string().optional(),
})

export const Route = createFileRoute('/api/v1/conversations/$conversationId/visitor-messages')({
  server: {
    handlers: {
      /** POST /api/v1/conversations/:id/visitor-messages — add a message the
       *  conversation's visitor wrote elsewhere, as that visitor. */
      POST: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CONVERSATION_SEND_ON_BEHALF,
          })
          const conversationId = parseTypeId<ConversationId>(
            params.conversationId,
            'conversation',
            'conversation ID'
          )

          const parsed = bodySchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const expected = parsed.data.visitorPrincipalId
            ? parseTypeId<PrincipalId>(
                parsed.data.visitorPrincipalId,
                'principal',
                'visitor principal ID'
              )
            : undefined

          const { sendRelayedVisitorMessage } =
            await import('@/lib/server/domains/conversation/relayed-visitor-message')
          const message = await sendRelayedVisitorMessage(
            serviceActorFromApiAuth(auth),
            {
              conversationId,
              expectedVisitorPrincipalId: expected,
              content: parsed.data.content,
              contentJson: markdownToSanitizedJson(parsed.data.content),
              attachments: parsed.data.attachments as ConversationAttachment[] | undefined,
            },
            { apiKeyId: auth.apiKey.id, principalId: auth.principalId }
          )

          return createdResponse(serializeMessage(message))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
