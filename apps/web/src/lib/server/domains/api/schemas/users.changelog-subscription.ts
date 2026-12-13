/**
 * Portal user changelog subscription API schema registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, createItemResponseSchema, asSchema } from '../openapi'
import {
  TimestampSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'

const ChangelogSubscriptionSchema = z.object({
  principalId: TypeIdSchema.meta({ description: 'Principal ID' }),
  subscribed: z.boolean().meta({ description: 'Whether the user receives changelog emails' }),
  source: z
    .enum(['auto', 'self_serve', 'csv_import', 'admin'])
    .nullable()
    .meta({ description: 'How the user first joined the subscriber list (null if never)' }),
  unsubscribedAt: TimestampSchema.nullable().meta({
    description: 'When the user opted out (null while subscribed or never subscribed)',
  }),
})

const principalIdParameter = {
  name: 'principalId',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const },
  description: 'Principal ID',
}

// Register GET /users/{principalId}/changelog-subscription
registerPath('/users/{principalId}/changelog-subscription', {
  get: {
    tags: ['Users'],
    summary: "Get a portal user's changelog subscription",
    description:
      'Whether a portal user receives changelog emails. Reflects opt-outs from the unsubscribe link in those emails.',
    parameters: [principalIdParameter],
    responses: {
      200: {
        description: 'Changelog subscription status',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ChangelogSubscriptionSchema, 'Subscription status'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Portal user not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register PUT /users/{principalId}/changelog-subscription
registerPath('/users/{principalId}/changelog-subscription', {
  put: {
    tags: ['Users'],
    summary: "Set a portal user's changelog subscription",
    description:
      'Subscribe or unsubscribe a portal user from changelog emails, for apps that collect the opt-in in their own account settings. ' +
      'Unsubscribing is the same soft opt-out as the email unsubscribe link. ' +
      "Use source `self_serve` when relaying the person's own choice, `admin` (default) when an operator decides.",
    parameters: [principalIdParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(
            z.object({
              subscribed: z.boolean().meta({ description: 'true to subscribe, false to opt out' }),
              source: z
                .enum(['self_serve', 'admin'])
                .optional()
                .meta({ description: 'Who made the choice (default admin)' }),
            })
          ),
        },
      },
    },
    responses: {
      200: {
        description: 'Updated changelog subscription status',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ChangelogSubscriptionSchema, 'Subscription status'),
          },
        },
      },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: asSchema(ValidationErrorSchema) } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Portal user not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})
