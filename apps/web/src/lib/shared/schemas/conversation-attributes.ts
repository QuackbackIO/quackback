import { z } from 'zod'
const fieldTypeSchema = z.enum([
  'text',
  'number',
  'select',
  'multi_select',
  'checkbox',
  'date',
  'date_time',
])
const sourceHintSchema = z.enum(['ai', 'workflow', 'agent'])

const createOptionSchema = z.strictObject({
  label: z.string().min(1).max(100),
  description: z.string().max(512).optional().nullable(),
})
const updateOptionSchema = createOptionSchema.extend({
  id: z.string().min(1).optional(),
})
export const createAttributeSchema = z.strictObject({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(128),
  description: z.string().max(512).optional().nullable(),
  fieldType: fieldTypeSchema,
  options: z.array(createOptionSchema).max(100).optional(),
  requiredToClose: z.boolean().optional(),
  sourceHint: sourceHintSchema.optional().nullable(),
  // select-only, enforced at the service layer (createConversationAttribute).
  aiDetect: z.boolean().optional(),
  detectOnClose: z.boolean().optional(),
})

// Field type (and key) are immutable after creation, so neither is accepted.
export const updateAttributeSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1).max(128).optional(),
  description: z.string().max(512).optional().nullable(),
  options: z.array(updateOptionSchema).max(100).optional(),
  requiredToClose: z.boolean().optional(),
  sourceHint: sourceHintSchema.optional().nullable(),
  // select-only, enforced at the service layer (updateConversationAttribute).
  aiDetect: z.boolean().optional(),
  detectOnClose: z.boolean().optional(),
})
const previewOptionSchema = z.strictObject({
  id: z.string().min(1).optional(),
  label: z.string().min(1).max(100),
  description: z.string().max(512).optional().nullable(),
})

export const previewAttributeDetectionSchema = z.strictObject({
  definition: z.strictObject({
    // Absent/blank for an unsaved, mid-creation definition — the service
    // falls back to an ephemeral key for the classification call itself.
    key: z.string().max(64).optional(),
    label: z.string().min(1).max(128),
    description: z.string().max(512).optional().nullable(),
    options: z.array(previewOptionSchema).max(100),
  }),
  sampleMessage: z.string().min(1).max(4000),
})

export const draftAttributeDescriptionsSchema = z.strictObject({
  label: z.string().min(1).max(128),
  optionLabels: z.array(z.string().min(1).max(100)).min(1).max(100),
})

export const attributeValueCountsSchema = z.strictObject({
  key: z.string().min(1).max(64),
  sinceDays: z.number().int().positive().max(365).optional(),
})
