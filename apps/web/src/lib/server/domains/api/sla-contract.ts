import { updateSchema } from '../sla/sla-input'
export { createSchema as slaCreate } from '../sla/sla-input'
export const slaPatch = updateSchema
  .omit({ id: true })
  .refine((p) => Object.keys(p).length > 0, 'Specify at least one field')
