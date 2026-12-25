import { z } from 'zod'
import {
  workflowGraphSchema,
  triggerSettingsSchema,
  triggerTypeSchema,
} from '@/lib/server/domains/workflows/workflow.schemas'
import { httpsUrl } from '@/lib/shared/schemas/auth'
export const workflowClass = z.enum(['customer_facing', 'background'])
export const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  class: workflowClass,
  triggerType: triggerTypeSchema,
  triggerSettings: triggerSettingsSchema.optional(),
  graph: workflowGraphSchema.optional(),
  sortOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
})
const revision = z
  .object({
    updatedAt: z.iso.datetime(),
    status: z.enum(['draft', 'live', 'paused']),
  })
  .optional()
  .describe('Object with updatedAt and status from workflows get. Stops if the workflow changed.')
export const updateSchema = z.strictObject({
  revision,
  id: z.string(),
  name: z.string().trim().min(1).max(120).optional(),
  class: workflowClass.optional(),
  triggerType: triggerTypeSchema.optional(),
  triggerSettings: triggerSettingsSchema.optional(),
  graph: workflowGraphSchema.optional(),
  sortOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
})
export const setStatusSchema = z.strictObject({
  revision,
  id: z.string(),
  status: z.enum(['draft', 'live', 'paused']),
})
export const idSchema = z.strictObject({ id: z.string() })
export const reorderSchema = z.strictObject({ ids: z.array(z.string()).min(1) })
export const workflowIdOnlySchema = z.strictObject({ workflowId: z.string() })
export const restoreWorkflowVersionSchema = z.strictObject({
  revision,
  workflowId: z.string(),
  versionId: z.string(),
})
export const previewSchema = z.strictObject({ workflowId: z.string(), conversationId: z.string() })
export const webhookSecretSchema = z.strictObject({ url: httpsUrl })
export const runManuallySchema = z.strictObject({
  workflowId: z.string(),
  conversationId: z.string(),
})
