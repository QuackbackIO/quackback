import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { providerName } from './integration-sync-contract'

export const integrationStart = z
  .strictObject({
    provider: providerName,
    subdomain: z
      .string()
      .max(63)
      .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/)
      .optional(),
  })
  .refine(
    (i) => (i.provider === 'zendesk') === (i.subdomain !== undefined),
    'A subdomain is required for Zendesk only.'
  )
const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const connection = z.strictObject({ revision })
const kind = z
  .string()
  .min(1)
  .max(50)
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
const destinationId = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f\x7f\\?#]+$/)
const parentId = destinationId.optional()
export const destinationSearch = z.strictObject({ kind, parentId })
export const destinationSelection = z.strictObject({ revision, kind, parentId, destinationId })
export const deliveryEvents = [
  'post.created',
  'comment.created',
  'post.status_changed',
  'changelog.published',
  'status.incident_created',
  'status.incident_updated',
  'status.maintenance_scheduled',
  'status.maintenance_started',
  'status.maintenance_completed',
  'status.component_changed',
  'status.monitor_up',
  'status.monitor_down',
  'conversation.created',
  'message.created',
] as const
const events = z
  .array(z.strictObject({ eventType: z.enum(deliveryEvents), enabled: z.boolean() }))
  .min(1)
  .max(deliveryEvents.length)
  .refine(
    (rows) => new Set(rows.map((r) => r.eventType)).size === rows.length,
    'Specify each event once.'
  )
export const integrationChange = z
  .strictObject({
    revision,
    enabled: z.boolean().optional(),
    onDeleteAction: z.enum(['archive', 'nothing']).optional(),
    events: events.optional(),
  })
  .refine((i) => Object.keys(i).length > 1, 'Choose at least one change.')
const channelId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,100}$/)
  .refine((id) => id !== 'default')
export const channelSettings = z.strictObject({
  revision,
  channelId,
  events,
  // Include the filter with every change. An explicit empty list means all boards.
  boardIds: z.array(z.string().refine((id) => isValidTypeId(id, 'board'))).max(200),
})
export const channelRemoval = z.strictObject({ revision, channelId })
