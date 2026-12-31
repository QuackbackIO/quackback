import { z } from 'zod'
import {
  connectorAssignmentsSchema,
  connectorAuthModeSchema,
  connectorCreateInputSchema,
  connectorUpdateInputSchema,
  connectorToolPoliciesSchema,
  CONNECTOR_BEARER_TOKEN_MAX_LENGTH,
} from '@/lib/shared/assistant/connectors'

const assignments = connectorAssignmentsSchema.strict()
const token = z
  .string()
  .min(1)
  .max(CONNECTOR_BEARER_TOKEN_MAX_LENGTH)
  .regex(/^[^\s]+$/)
export const connectorAdd = connectorCreateInputSchema
  .extend({
    assignments: assignments.default({ agent: false, copilot: false }),
    bearerToken: token.optional(),
  })
  .strict()
  .refine(
    (body) => (body.authMode === 'bearer') === (body.bearerToken !== undefined),
    'Provide a token exactly for bearer authentication.'
  )
export const connectorChange = connectorUpdateInputSchema
  .omit({ id: true, url: true, bearerToken: true, clearBearerToken: true })
  .extend({
    assignments: assignments.optional(),
    authMode: connectorAuthModeSchema.exclude(['bearer']).optional(),
    toolPolicies: connectorToolPoliciesSchema
      .extend({ groupDefaults: connectorToolPoliciesSchema.shape.groupDefaults.strict() })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0)
export const connectorToken = z.strictObject({ bearerToken: token })
