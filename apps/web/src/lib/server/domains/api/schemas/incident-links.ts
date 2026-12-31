import { resource } from './resource'
import { linkSearch, linkChoice, sharedReply } from '../incident-links-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const optionalText = z.string().nullable()
const brief = z.object({
  id,
  posted: z.boolean(),
  name: z.string(),
  impact: optionalText,
  downStatus: optionalText,
  lifecycle: optionalText,
  startedAt: z.string(),
})
const target = brief.extend({
  postedAt: optionalText,
  end: optionalText,
  endedAt: optionalText,
  reply: z.object({ body: z.string(), authorName: optionalText }),
})
const reply = z.object({
  linkId: id,
  replyState: z.string(),
  repliedAt: optionalText,
  replyError: optionalText,
})
const thread = reply.extend({
  conversationId: id,
  contactName: optionalText,
  subject: optionalText,
  preview: optionalText,
  conversationStatus: z.string(),
  linkedAt: z.string(),
  linkedByName: optionalText,
})

resource('/status/incidents/linkable', 'Status', {
  get: {
    summary: 'Find up to 20 open incidents or unposted downtimes to link',
    query: linkSearch,
    data: z.array(brief),
  },
})
resource('/conversations/{conversationId}/incident', 'Status', {
  get: {
    summary: 'Show the current or most recent linked incident and planned reply',
    description: 'Requires read:feedback + read:chat and all corresponding workspace permissions.',
    data: z.object({ link: reply.extend({ target }).nullable() }),
  },
  post: {
    summary: 'Link to an open incident and schedule a customer reply on resolution',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    body: linkChoice,
    data: z.object({ linkId: id }),
  },
})
resource('/status/links/{incidentLinkId}', 'Status', {
  delete: {
    summary: 'Remove a pending incident reply by link ID',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    data: z.object({ linkId: id }),
  },
})
resource('/status/incidents/{incidentId}/conversations', 'Status', {
  get: {
    summary: 'Read the shared reply and linked conversations in your queues',
    description: 'Requires read:feedback + read:chat and all corresponding workspace permissions.',
    data: z.object({ target, conversations: z.array(thread) }),
  },
})
resource('/status/incidents/{incidentId}/reply', 'Status', {
  put: {
    summary: 'Set the reply sent as you to all linked conversations on resolution',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    body: sharedReply,
    data: z.object({ planned: z.boolean() }),
  },
})
resource('/status/incidents/{incidentId}/retry-replies', 'Status', {
  post: {
    summary: 'Retry failed customer replies as you for a settled incident',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    data: z.object({ queued: z.number() }),
  },
})
resource('/status/downtimes/{downtimeId}/conversations', 'Status', {
  get: {
    summary: 'Read the shared reply and linked conversations in your queues',
    description: 'Requires read:feedback + read:chat and all corresponding workspace permissions.',
    data: z.object({ target, conversations: z.array(thread) }),
  },
})
resource('/status/downtimes/{downtimeId}/reply', 'Status', {
  put: {
    summary: 'Set the reply sent as you to all linked conversations on resolution',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    body: sharedReply,
    data: z.object({ planned: z.boolean() }),
  },
})
resource('/status/downtimes/{downtimeId}/retry-replies', 'Status', {
  post: {
    summary: 'Retry failed customer replies as you for a settled downtime',
    description:
      'Requires write:feedback + write:chat + write:account and all corresponding workspace permissions.',
    data: z.object({ queued: z.number() }),
  },
})
