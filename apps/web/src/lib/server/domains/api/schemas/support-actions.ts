import { resource } from './resource'
import {
  labelBody,
  editLabelBody,
  snoozeBody,
  endBody,
  suggestPostBody,
  sharePostBody,
  convertBody,
  linkBody,
  pairBody,
} from '../support-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'

const label = z.object({ id, name: z.string(), color: z.string() })
const state = z.object({ id, status: z.string() })
const message = z.object({ messageId: id })
const converted = z.object({ postId: id, created: z.boolean(), boardSlug: z.string().nullable() })
const link = z.object({ ticketId: id, trackerTicketId: id, linked: z.boolean() })

resource('/conversation-tags', 'Conversations', {
  get: { summary: 'List active conversation labels', data: z.array(label) },
  post: {
    summary: 'Create or reuse a conversation label',
    body: labelBody,
    created: true,
    data: label.extend({
      description: z.string().nullable(),
      createdAt: z.string().datetime(),
      deletedAt: z.string().datetime().nullable(),
    }),
  },
})
resource('/conversation-tags/usage', 'Conversations', {
  get: {
    summary: 'Include archived conversation labels and usage counts',
    data: z.array(label.extend({ archived: z.boolean(), count: z.number() })),
  },
})
resource('/conversation-tags/{labelId}', 'Conversations', {
  patch: { summary: 'Rename or recolor a label', body: editLabelBody, data: label },
  delete: {
    summary: 'Archive a conversation label',
    data: z.object({ id, archived: z.boolean() }),
  },
})
resource('/conversation-tags/{labelId}/restore', 'Conversations', {
  post: { summary: 'Restore a conversation label', data: label },
})
resource('/conversation-tags/{labelId}/purge', 'Conversations', {
  delete: {
    summary: 'Permanently delete a previously archived label',
    data: z.object({ id, deleted: z.boolean() }),
  },
})
resource('/conversations/{conversationId}/snooze', 'Conversations', {
  post: {
    summary: 'Snooze a conversation until a given time, or the next reply with null',
    body: snoozeBody,
    data: state.extend({ until: z.string().nullable() }),
  },
})
resource('/conversations/{conversationId}/end', 'Conversations', {
  post: {
    summary: 'End a conversation with a reason and optional note',
    body: endBody,
    data: state,
  },
})
resource('/conversations/{conversationId}/restore', 'Conversations', {
  post: { summary: 'Return a spam conversation to the open queue', data: state },
})
resource('/conversations/{conversationId}/suggest-post', 'Conversations', {
  post: {
    summary: 'Suggest feedback privately to the team on a closed conversation',
    description: 'Requires write:chat + read:feedback and all corresponding workspace permissions.',
    body: suggestPostBody,
    created: true,
    data: message,
  },
})
resource('/conversations/{conversationId}/share-post', 'Conversations', {
  post: {
    summary: 'Send a feedback post card to the customer',
    description: 'Requires write:chat + read:feedback and all corresponding workspace permissions.',
    body: sharePostBody,
    created: true,
    data: message,
  },
})
resource('/conversations/{conversationId}/posts', 'Conversations', {
  get: {
    summary: 'List feedback linked to a conversation',
    description: 'Requires read:chat + read:feedback and all corresponding workspace permissions.',
    data: z.array(z.object({ postId: id, title: z.string(), boardSlug: z.string() })),
  },
  post: {
    summary: 'Publish feedback as the customer and send a confirmation card',
    description:
      'Only the supplied title, content and selected files go into the post. The visitor is credited and subscribed. Requires write:feedback and write:chat.',
    body: convertBody,
    created: true,
    data: converted,
  },
})
resource('/conversations/{conversationId}/track', 'Conversations', {
  post: {
    summary: 'Vote on the customer’s behalf and send a confirmation card',
    description:
      'Requires write:feedback + write:chat and all corresponding workspace permissions.',
    body: sharePostBody,
    data: converted,
  },
})
resource('/posts/{postId}/conversations', 'Posts', {
  get: {
    summary: 'List visible conversations linked to this post',
    description: 'Requires read:chat + read:feedback and all corresponding workspace permissions.',
    data: z.array(
      z.object({ conversationId: id, subject: z.string().nullable(), status: z.string() })
    ),
  },
})
resource('/tickets/{ticketId}/links', 'Tickets', {
  get: {
    summary: 'Show the tracker or visible tickets it tracks',
    data: z.object({
      ticketId: id,
      trackerTicketId: id.nullable(),
      linkedTicketIds: z.array(id),
      hiddenCount: z.number(),
    }),
  },
  post: { summary: 'Link a customer ticket to a tracker', body: linkBody, data: link },
  delete: { summary: 'Detach a ticket from its tracker', body: linkBody, data: link },
})
resource('/tickets/{ticketId}/conversation', 'Tickets', {
  post: {
    summary: 'Link a ticket to a visible support conversation',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: pairBody,
    data: z.object({ ticketId: id, conversationId: id }),
  },
})
resource('/conversations/{conversationId}/post-files', 'Conversations', {
  get: {
    summary: 'List customer-visible files available for conversion to feedback',
    description: 'Requires read:chat + write:feedback and all corresponding workspace permissions.',
    data: z.array(
      z.object({
        fileId: id,
        name: z.string(),
        contentType: z.string(),
        size: z.number(),
        family: z.string(),
      })
    ),
  },
})
