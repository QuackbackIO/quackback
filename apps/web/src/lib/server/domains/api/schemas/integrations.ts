import { resource } from './resource'
import {
  integrationChange,
  connection,
  destinationSearch,
  integrationStart,
  destinationSelection,
  channelSettings,
  channelRemoval,
} from '../integrations-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string()
const basic = z.object({ id, provider: text, status: text, connectedAt: text.nullable() })
const options = z.object({
  destinations: z.array(
    z.object({ kind: text, label: text, parent: text.nullable(), selectable: z.boolean() })
  ),
  channelRouting: z.boolean(),
  issueSearch: z.boolean(),
  issueStatuses: z.boolean(),
  events: z.array(text),
})
const detail = basic.extend({
  ...options.shape,
  revision: text,
  onDeleteAction: text,
  lastErrorAt: text.nullable(),
  summary: z.object({
    hasDestination: z.boolean(),
    hasParent: z.boolean(),
    eventCount: z.number(),
    channelCount: z.number(),
  }),
  mappings: z.array(
    z.object({
      channelId: text.nullable(),
      eventType: text,
      enabled: z.boolean(),
      boardIds: z.array(id),
    })
  ),
})

resource('/integrations', 'Integrations', {
  get: { summary: 'List connected integrations', data: z.array(basic) },
})
resource('/integrations/catalog', 'Integrations', {
  get: {
    summary: 'List registered providers, availability, destinations and events',
    data: z.array(
      options.extend({
        provider: text,
        name: text,
        description: text,
        category: text,
        available: z.boolean(),
        managed: z.boolean(),
        oauth: z.boolean(),
        capabilities: z.array(text),
      })
    ),
  },
})
resource('/integrations/{integrationId}', 'Integrations', {
  get: { summary: 'Inspect the current revision and delivery settings', data: detail },
  patch: {
    summary: 'Pause, resume or configure integration events',
    description:
      'Use the current revision. Enabling deliveries requires access to the corresponding event data.',
    body: integrationChange,
    data: detail,
  },
  delete: {
    summary: 'Disconnect the reviewed installation',
    body: connection,
    data: z.object({ id }),
  },
})
resource('/integrations/{integrationId}/destinations', 'Integrations', {
  get: {
    summary: 'List destinations from the connected account',
    description:
      "Use the kind names from integrations get. For a dependent list include the parent's ID.",
    query: destinationSearch,
    data: z.array(z.object({ id: text, name: text })),
  },
})
resource('/integrations/authorize', 'Integrations', {
  post: {
    summary: 'Start a five-minute sign-in as the personal key owner',
    description:
      'Open the private authorization URL in your browser as the same teammate. Existing mappings require permission to read those events.',
    body: integrationStart,
    data: z.object({ provider: text, authorizationUrl: text, expiresInSeconds: z.number() }),
  },
})
resource('/integrations/{integrationId}/destination', 'Integrations', {
  put: {
    summary: 'Choose a verified project, team, repository or list',
    body: destinationSelection,
    data: detail,
  },
})
resource('/integrations/{integrationId}/channel', 'Integrations', {
  put: {
    summary: 'Configure channel events and boards',
    description:
      'An empty boardIds array means all boards. Support events require read:chat and workspace-wide conversation access.',
    body: channelSettings,
    data: detail,
  },
  delete: { summary: 'Stop all deliveries to this channel', body: channelRemoval, data: detail },
})
