/**
 * Help center re-embedding API registration.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  createItemResponseSchema,
  createRequestBodySchema,
  asSchema,
  TypeIdSchema,
} from '../openapi'
import { errorResponses } from './errors'

const ReembedBodySchema = createRequestBodySchema({
  scope: z.enum(['all', 'missing']).optional().meta({
    description: 'missing leaves out articles that already have an embedding. Default all',
  }),
  articleIds: z
    .array(TypeIdSchema)
    .min(1)
    .max(500)
    .optional()
    .meta({ description: 'Only these articles' }),
})

registerPath('/help-center/reembed', {
  post: {
    tags: ['Help Center'],
    summary: 'Re-embed help center articles',
    description:
      'Queues a new search embedding for articles, drafts included, for example after the embedding model changed. The work runs in the background. An article already waiting is not queued twice; deleted and unknown articles are skipped. Answers 409 when no AI embedding model is configured. Requires the help_center.manage permission.',
    requestBody: {
      required: false,
      content: { 'application/json': { schema: asSchema(ReembedBodySchema) } },
    },
    responses: {
      202: {
        description: 'Articles queued',
        content: {
          'application/json': {
            schema: createItemResponseSchema(
              z.object({ queued: z.number().int() }),
              'HelpCenterReembed'
            ),
          },
        },
      },
      ...errorResponses(400, 403, 409),
      404: { description: 'Not found, or the help center feature is disabled' },
    },
  },
})
