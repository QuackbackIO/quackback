import { resource } from './resource'
import { validationErrors } from './errors'
import {
  transcriptOptions,
  messageAnchor,
  muteLength,
  teamTarget,
  participantAddress,
  participantTarget,
  agentStatus,
} from '../thread-controls-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const nullable = z.string().nullable()
const receipt = z.object({ ok: z.literal(true) })
const transcript = z.object({
  filename: z.string(),
  mimeType: z.literal('text/markdown'),
  count: z.number(),
  content: z.string(),
})
const watchState = z.object({ watching: z.boolean(), reason: nullable, mutedUntil: nullable })
const agent = z.object({ availability: z.enum(['online', 'away']) })

resource('/tickets/{ticketId}/transcript', 'Tickets', {
  get: {
    summary: 'Save a private Markdown ticket transcript, excluding internal notes by default',
    query: transcriptOptions,
    errors: validationErrors('TRANSCRIPT_TOO_LARGE', 'INVALID_CURSOR'),
    data: transcript,
  },
})
resource('/conversations/{conversationId}/transcript', 'Conversations', {
  get: {
    summary: 'Save a private Markdown conversation transcript, excluding internal notes by default',
    query: transcriptOptions,
    errors: validationErrors('TRANSCRIPT_TOO_LARGE', 'INVALID_CURSOR'),
    data: transcript,
  },
})
resource('/tickets/{ticketId}/activity', 'Tickets', {
  get: {
    summary: 'Show up to 200 recent ticket events and actors',
    data: z.array(
      z.object({
        id,
        type: z.string(),
        principalId: id.nullable(),
        actorName: nullable,
        actorViaApi: z.boolean(),
        createdAt: z.string(),
      })
    ),
  },
})
resource('/tickets/{ticketId}/provenance', 'Tickets', {
  get: {
    summary: 'List accessible conversations that contributed to this ticket',
    description: 'Requires read:chat and all corresponding workspace permissions.',
    data: z.array(z.object({ id })),
  },
})
resource('/tickets/{ticketId}/read', 'Tickets', {
  post: {
    summary: 'Mark a ticket read for the team',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    data: receipt,
  },
})
resource('/tickets/{ticketId}/unread', 'Tickets', {
  post: {
    summary: 'Mark a ticket unread for the team from a message',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: messageAnchor,
    data: receipt,
  },
})
resource('/conversations/{conversationId}/unread', 'Conversations', {
  post: {
    summary: 'Mark a conversation unread for the team from a message',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: messageAnchor,
    data: receipt,
  },
})
resource('/tickets/{ticketId}/watch', 'Tickets', {
  get: { summary: 'Show your ticket notification state', data: watchState },
  post: { summary: 'Watch this ticket', data: watchState },
})
resource('/tickets/{ticketId}/unwatch', 'Tickets', {
  post: { summary: 'Stop watching this ticket', data: watchState },
})
resource('/tickets/{ticketId}/mute', 'Tickets', {
  post: {
    summary: 'Mute a watched ticket for 1 to 30 days',
    body: muteLength,
    errors: validationErrors('NOT_WATCHING'),
    data: watchState,
  },
})
resource('/tickets/{ticketId}/unmute', 'Tickets', {
  post: {
    summary: 'Receive notifications again on a watched ticket',
    errors: validationErrors('NOT_WATCHING'),
    data: watchState,
  },
})
resource('/tickets/{ticketId}/watchers', 'Tickets', {
  get: {
    summary: 'List ticket watchers',
    data: z.array(
      z.object({
        principalId: id,
        displayName: nullable,
        avatarUrl: nullable,
        reason: z.string(),
        mutedUntil: nullable,
        role: z.string(),
        isTeamMember: z
          .boolean()
          .describe('False for the requester and the customers it is shared with'),
      })
    ),
  },
  post: {
    summary: 'Add an active teammate who can view the ticket as a watcher',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: teamTarget,
    errors: validationErrors('INVALID_WATCHER'),
    data: z.object({ principalId: id, watching: z.boolean() }),
  },
})
resource('/tickets/{ticketId}/watchers/remove', 'Tickets', {
  post: {
    summary: 'Remove a ticket watcher',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: teamTarget,
    data: z.object({ principalId: id, watching: z.boolean() }),
  },
})
resource('/conversations/{conversationId}/participants', 'Conversations', {
  get: {
    summary: 'List additional customers receiving replies',
    data: z.array(z.object({ principalId: id, displayName: nullable, email: nullable })),
  },
  post: {
    summary: 'Send future public replies to another customer by email',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: participantAddress,
    data: z.object({ principalId: id }),
  },
})
resource('/conversations/{conversationId}/participants/remove', 'Conversations', {
  post: {
    summary: 'Stop sending future replies to another customer',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: participantTarget,
    data: z.object({ removed: z.boolean() }),
  },
})
resource('/inbox/availability', 'Inbox', {
  get: { summary: 'Show your manual routing availability', data: agent },
  patch: {
    summary: 'Set your manual availability for routing while connected',
    body: agentStatus,
    data: agent,
  },
})
