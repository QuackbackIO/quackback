import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { connection } from './integrations-contract'

const remote = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (name) =>
      name.trim() !== '' &&
      !/[\u0000-\u001f\u007f]/.test(name) &&
      !['__proto__', 'constructor', 'prototype'].includes(name),
    'Use a nonempty external status name without control characters.'
  )
const post = z
  .string()
  .refine((value) => isValidTypeId(value, 'post_status'), 'Use a post status ID.')
const ticket = z
  .string()
  .refine((value) => isValidTypeId(value, 'ticket_status'), 'Use a ticket status ID.')
function mapping<K extends z.ZodString, V extends z.ZodType>(key: K, value: V) {
  return z
    .record(key, value)
    .refine(
      (values) => Object.keys(values).length <= 500,
      'At most 500 mappings are allowed per direction.'
    )
}

export const statusMaps = z.strictObject({
  statusMappings: mapping(remote, post.nullable())
    .describe('External status name to post status ID, or null to ignore.')
    .optional(),
  ticketStatusMappings: mapping(remote, ticket.nullable())
    .describe('External status name to ticket status ID, or null to ignore.')
    .optional(),
  pushStatusMappings: mapping(post, remote)
    .describe('Post status ID to remote status name for outbound review.')
    .optional(),
  ticketPushStatusMappings: mapping(ticket, remote)
    .describe('Ticket status ID to remote status name for outbound review.')
    .optional(),
})
export const updateSync = connection
  .extend(statusMaps.shape)
  .refine(
    (change) => Object.keys(change).length > 1,
    'Supply at least one status map. Use {} to clear a direction.'
  )
export { connection }
