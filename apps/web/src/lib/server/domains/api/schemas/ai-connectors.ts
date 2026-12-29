import { resource } from './resource'
import { connectorAdd, connectorChange, connectorToken } from '../ai-connectors-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string().nullable()
const tool = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  group: z.enum(['read', 'write']),
  destructive: z.boolean(),
  policy: z.string(),
  isOverride: z.boolean(),
  isNew: z.boolean(),
})
const connector = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  origin: z.string(),
  authMode: z.enum(['none', 'oauth', 'bearer']),
  hasSecret: z.boolean(),
  enabled: z.boolean(),
  status: z.string(),
  toolPolicies: z.object({
    groupDefaults: z.object({ read: z.string(), write: z.string() }),
    tools: z.record(z.string(), z.string()),
  }),
  assignments: z.object({
    agent: z.boolean(),
    copilot: z.boolean(),
    workspace: z.boolean().optional(),
  }),
  tools: z.array(tool),
  toolCount: z.number(),
  lastSyncedAt: text,
  lastCallAt: text,
  lastErrorAt: text,
  createdAt: z.string(),
  updatedAt: z.string(),
})

resource('/ai/connectors', 'Quackback AI', {
  get: {
    summary:
      'List AI connectors and their tool policies without tokens, endpoint paths or raw errors',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.array(connector),
  },
  post: {
    summary: 'Register an HTTPS MCP connector from private JSON. Unassigned by default',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: connectorAdd,
    created: true,
    data: connector.extend({ authorizationRequired: z.boolean() }),
  },
})
resource('/ai/connectors/{connectorId}', 'Quackback AI', {
  get: {
    summary: 'Inspect cached tools, permissions and the last refresh',
    description: 'The shared library is visible to managers of either assistant.',
    data: connector,
  },
  patch: {
    summary: 'Configure assignments, tool policies, name or authentication mode',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: connectorChange,
    data: connector,
  },
  delete: {
    summary: 'Remove this connection, credentials and cached tools',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ id }),
  },
})
resource('/ai/connectors/{connectorId}/token', 'Quackback AI', {
  put: {
    summary: 'Set bearer authentication from private JSON, then refresh the connector',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: connectorToken,
    data: connector,
  },
})
resource('/ai/connectors/{connectorId}/authorize', 'Quackback AI', {
  post: {
    summary: 'Start OAuth consent and save a private link, valid for ten minutes',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change. Open the link in a browser where the owner of the API key is signed in to this workspace.',
    data: z.object({ id, authorizationUrl: z.string(), expiresInSeconds: z.number() }),
  },
})
resource('/ai/connectors/{connectorId}/refresh', 'Quackback AI', {
  post: {
    summary: 'Refresh the tool catalog from the configured server',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: connector,
  },
})
