import { z } from 'zod'
import {
  createSchema,
  updateSchema,
  setStatusSchema,
  reorderSchema,
  runManuallySchema,
} from '../workflows/workflow-input'
export { webhookSecretSchema as workflowWebhookSecret } from '../workflows/workflow-input'
export const workflowCreate = createSchema
export const workflowPatch = updateSchema
  .omit({ id: true })
  .refine((p) => Object.keys(p).some((field) => field !== 'revision'), 'Specify at least one field')
export const workflowStatus = setStatusSchema.omit({ id: true })
export const workflowRestore = updateSchema.pick({ revision: true })
export const workflowOrder = reorderSchema.extend({ ids: z.array(z.string()).min(1).max(500) })
export const workflowRun = runManuallySchema.omit({ workflowId: true })
