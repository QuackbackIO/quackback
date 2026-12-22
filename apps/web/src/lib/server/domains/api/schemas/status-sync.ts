import { resource } from './resource'
import { updateSync, connection } from '../status-sync-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const text = z.string()
const inbound = z.record(text, text.nullable())
const push = z.record(text, text)
const detail = z.object({
  id,
  provider: text,
  revision: text,
  enabled: z.boolean(),
  registration: z.enum(['manual', 'automatic', 'unsupported']),
  inbound: text.nullable(),
  outboundReview: z.boolean(),
  statusMappings: inbound,
  ticketStatusMappings: inbound,
  pushStatusMappings: push,
  ticketPushStatusMappings: push,
})

resource('/integrations/{integrationId}/status-sync', 'Integrations', {
  get: {
    summary: 'Show inbound and outbound status maps and review revision',
    description:
      'Inbound status synchronization and outbound status review are independent. Shows the registration method without credentials.',
    data: detail,
  },
  put: {
    summary: 'Replace selected status maps for posts and tickets',
    description:
      'Supply at least one map. Omitted directions remain unchanged. Use {} to clear a direction and null to ignore a remote status. Use the revision from integrations status-sync.',
    body: updateSync,
    data: detail,
  },
})
resource('/integrations/{integrationId}/status-sync/enable', 'Integrations', {
  post: {
    summary: 'Register an inbound status webhook',
    description:
      'For manual registration, install the callback URL and secret in the provider. The API returns the secret only on enable.',
    body: connection,
    data: z.object({
      id,
      enabled: z.literal(true),
      manual: z.boolean(),
      callbackUrl: z.string().optional(),
      webhookSecret: z.string().optional(),
    }),
  },
})
resource('/integrations/{integrationId}/status-sync/disable', 'Integrations', {
  post: {
    summary: 'Disable inbound status sync and preserve existing maps',
    description:
      'When cleanupRequired is true, remove the webhook at the provider. Outbound status review remains independent.',
    body: connection,
    data: z.object({ id, enabled: z.literal(false), cleanupRequired: z.boolean() }),
  },
})
