import { z } from 'zod'
import {
  assistantAgentKnowledgeSchema,
  assistantCopilotKnowledgeSchema,
  assistantToolRuleSchema,
  assistantAvatarUrlSchema,
  ASSISTANT_NAME_MAX_LENGTH,
  assistantToneSchema,
  assistantResponseLengthSchema,
  ASSISTANT_ADDITIONAL_INSTRUCTIONS_MAX_LENGTH,
} from '@/lib/shared/assistant/config'

const revision = z.int32().positive().describe('Current revision from agent get or copilot get')
const toolRules = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/), assistantToolRuleSchema)
  .describe(
    'Replace the full map of built-in write tools. Use ask, allow or deny. An empty map returns all tools to role defaults.'
  )
// Explicit booleans here avoid applying persisted-config defaults to omitted PATCH fields.
const nonempty = (patch: object) => Object.keys(patch).length > 0
const agentSources = assistantAgentKnowledgeSchema
  .extend({ documents: z.boolean() })
  .strict()
  .partial()
  .refine(nonempty)
const copilotSources = assistantCopilotKnowledgeSchema
  .extend({ documents: z.boolean() })
  .strict()
  .partial()
  .refine(nonempty)
const changed = (input: object) => Object.keys(input).length > 1
export const agentSettings = z
  .strictObject({
    expectedRevision: revision,
    name: z.string().trim().min(1).max(ASSISTANT_NAME_MAX_LENGTH).optional(),
    avatarUrl: assistantAvatarUrlSchema.nullish(),
    tone: assistantToneSchema.optional(),
    responseLength: assistantResponseLengthSchema.optional(),
    instructions: z.string().max(ASSISTANT_ADDITIONAL_INSTRUCTIONS_MAX_LENGTH).optional(),
    handoff: z.boolean().optional(),
    knowledge: agentSources.optional(),
    toolRules: toolRules.optional(),
  })
  .refine(changed)
export const copilotSettings = z
  .strictObject({
    expectedRevision: revision,
    qa: z.boolean().optional(),
    knowledge: copilotSources.optional(),
    toolRules: toolRules.optional(),
  })
  .refine(changed)

export const deploymentState = z.strictObject({ enabled: z.boolean(), respond: z.boolean() })
export const deploymentChange = deploymentState.extend({
  expected: deploymentState.describe(
    'Current deployment from agent deployment. Both flags must still match at apply time.'
  ),
})
