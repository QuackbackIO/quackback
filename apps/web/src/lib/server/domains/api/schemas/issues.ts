import { resource } from './resource'
import { conflictErrors } from './errors'
import {
  issueReference,
  issuePreview,
  issueCreate,
  issueSearch,
  issueProvider,
} from '../issues-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string(),
  maybe = text.nullable()
const link = z.object({
  id,
  integrationType: text,
  externalId: text,
  externalDisplayId: maybe,
  remoteTitle: maybe,
  remoteState: maybe,
  remoteAssigneeName: maybe,
  remoteAssigneeAvatarUrl: maybe,
  createdAt: text,
})
const operation = z.object({ operationId: z.uuid(), state: text })

resource('/tickets/{ticketId}/issues', 'Tickets', {
  get: {
    summary: 'List external issue links and available trackers',
    data: z.object({
      links: z.array(link),
      trackers: z.array(
        z.object({
          integrationType: text,
          name: text,
          canLink: z.boolean(),
          canCreate: z.boolean(),
          destination: maybe,
          scope: text,
        })
      ),
    }),
  },
  post: {
    summary: 'Link an existing issue by reference or URL',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    body: issueReference,
    data: link,
  },
})
resource('/tickets/{ticketId}/issues/{issueLinkId}', 'Tickets', {
  delete: {
    summary: 'Remove an external issue link without changing the remote issue',
    description: 'Requires write:chat and all corresponding workspace permissions.',
    data: z.object({ id }),
  },
})
resource('/tickets/{ticketId}/issue-preview', 'Tickets', {
  get: {
    summary: 'Review the exact title, body, tracker and destination',
    description:
      'Include the first customer-visible message only with message=include. Requires access to any linked conversation for that option.',
    query: issuePreview,
    data: z.object({
      title: text,
      bodyMarkdown: text,
      provider: text,
      destinationLabel: maybe,
      message: z.enum(['omit', 'include']),
      revision: text,
    }),
  },
})
resource('/tickets/{ticketId}/issue-operations', 'Tickets', {
  post: {
    summary: 'Queue the reviewed issue for creation in the connected tracker',
    description:
      'Use the provider, message choice and revision from tickets issue-preview. One creation per ticket and destination. Check issue-status before retrying.',
    body: issueCreate,
    errors: conflictErrors('STALE_REVIEW'),
    data: operation,
  },
})
resource('/tickets/{ticketId}/issue-operations/{operationId}', 'Tickets', {
  get: {
    summary: 'Check the status of a queued external issue',
    data: operation.extend({ provider: text, updatedAt: text }),
  },
})
resource('/posts/{postId}/issues', 'Posts', {
  get: {
    summary: 'List active external issue links and archive defaults',
    data: z.array(
      z.object({
        id,
        integrationType: text,
        externalId: text,
        externalDisplayId: maybe,
        remoteTitle: maybe,
        remoteState: maybe,
        remoteAssigneeName: maybe,
        remoteAssigneeAvatarUrl: maybe,
        integrationActive: z.boolean(),
        syncManaged: z.boolean(),
        onDeleteDefault: z.enum(['archive', 'nothing']),
      })
    ),
  },
})
resource('/integrations/issue-search', 'Integrations', {
  get: {
    summary: 'Search existing tracker items by title',
    description:
      'Searches the selected destination on a connected tracker. Use displayId as the reference when linking a ticket. The provider must support issue search.',
    query: issueSearch,
    data: z.array(z.object({ externalId: text, displayId: maybe, title: text })),
  },
})
resource('/integrations/issue-statuses', 'Integrations', {
  get: {
    summary: 'Look up available status identifiers for an integration',
    query: issueProvider,
    data: z.array(z.object({ id: text, name: text })),
  },
})
