import { z } from 'zod'
import { resource } from './resource'
import { cursorListErrors } from './errors'
import { auditFilters } from '../audit-contract'
const text = z.string().nullable()
const event = z.object({
  id: z.string(),
  occurredAt: z.string(),
  eventType: z.string(),
  eventOutcome: z.string(),
  actorUserId: text,
  actorEmail: text,
  actorRole: text,
  actorRoleName: text,
  actorIp: text,
  actorUserAgent: text,
  targetType: text,
  targetId: text,
  beforeValue: z.unknown(),
  afterValue: z.unknown(),
  metadata: z.unknown(),
  requestId: text,
  actorType: text,
  authMethod: text,
  channel: text,
  credentialKind: text,
  credentialId: text,
  clientName: text,
  onBehalfOfPrincipalId: text,
  onBehalfOfName: text,
})
resource('/audit', 'Access', {
  get: {
    summary: 'List audit events by actor, time or event type',
    description:
      'Requires a personal read:access grant and audit.view on a workspace with audit logs. Continue with the same filters and the last cursor.',
    query: auditFilters,
    errors: cursorListErrors,
    data: z.array(event),
  },
})
