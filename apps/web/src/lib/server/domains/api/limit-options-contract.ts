import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

const revision = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .describe('Revision of the choice from billing limits or workspace limits')
function unique<T>(ids: T[]) {
  return new Set(ids).size === ids.length
}
export const chooseBoard = z.strictObject({
  revision,
  boardId: z.string().refine((id) => isValidTypeId(id, 'board')),
})
export const chooseMembers = z.strictObject({
  revision,
  principalIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'principal')))
    .max(500)
    .refine(unique)
    .describe('Teammates to prioritize in addition to the guaranteed seats'),
})
export const chooseComponents = z.strictObject({
  revision,
  componentIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'status_component')))
    .max(500)
    .refine(unique)
    .describe('Status components to keep public'),
})
export const chooseDomains = z.strictObject({
  revision,
  sendingDomainIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'sending_domain')))
    .max(500)
    .refine(unique)
    .describe('Sending domains to keep active'),
})
