import { resource } from './resource'
import { messageQuery, messageEdit, messageReaction } from '../messages-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const nullable = z.string().nullable()
const flag = z.object({ flaggedAt: nullable })
const reaction = z.object({ emoji: z.string(), count: z.number(), hasReacted: z.boolean() })
const result = z.object({ reactions: z.array(reaction) })
const messageRow = z.object({
  id,
  conversationId: id.nullable(),
  ticketId: id.nullable(),
  authorName: nullable,
  authorPrincipalId: id.nullable(),
  content: z.string(),
  senderType: z.string(),
  isInternal: z.boolean(),
  isAssistant: z.boolean(),
  createdAt: z.string(),
  editedAt: nullable,
  flaggedAt: nullable,
  attachments: z.array(
    z.object({ name: z.string(), url: z.string(), contentType: z.string(), size: z.number() })
  ),
  reactions: z.array(reaction.extend({ hasReacted: z.boolean().nullable() })),
})

resource('/messages/{messageId}', 'Conversations', {
  get: {
    summary: 'Read a visible message, reactions and attachments',
    description:
      'The message must belong to a thread you can view. Add read:account to include your own flag and reaction status.',
    query: messageQuery,
    data: messageRow,
  },
  patch: {
    summary: 'Replace your agent message with plain text',
    description:
      'You must still have permission to write this type of message. Applies to your dashboard messages and those sent with this specific personal key.',
    body: messageEdit,
    data: z.object({ id, editedAt: nullable, isInternal: z.boolean() }),
  },
  delete: {
    summary: 'Soft-delete your message or moderate a thread',
    data: z.object({ id, deleted: z.boolean() }),
  },
})
resource('/messages/saved', 'Conversations', {
  get: {
    summary: 'List up to 100 of your most recently saved messages',
    data: z.array(
      z.object({
        messageId: id,
        conversationId: id.nullable(),
        ticketId: id.nullable(),
        preview: z.string(),
        authorName: z.string(),
        authorViaApi: z.boolean().optional(),
        conversationLabel: z.string(),
        flaggedAt: z.string(),
      })
    ),
  },
})
resource('/messages/{messageId}/saved', 'Conversations', {
  put: {
    summary: 'Save a message for later',
    description: 'Requires write:chat + write:account and all corresponding workspace permissions.',
    data: flag,
  },
  delete: {
    summary: 'Remove a message from Saved for later',
    description: 'Requires write:chat + write:account and all corresponding workspace permissions.',
    data: flag,
  },
})
resource('/messages/{messageId}/reaction', 'Conversations', {
  post: {
    summary: 'Add your reaction to a message',
    description: 'Requires write:chat + write:account and all corresponding workspace permissions.',
    body: messageReaction,
    data: result,
  },
})
resource('/messages/{messageId}/reaction/remove', 'Conversations', {
  post: {
    summary: 'Remove your reaction to a message',
    description: 'Requires write:chat + write:account and all corresponding workspace permissions.',
    body: messageReaction,
    data: result,
  },
})
