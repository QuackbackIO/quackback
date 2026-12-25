import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, ErrorResponseSchema } from '../openapi'
import { planInputSchema, applyInputSchema, reviewSummarySchema } from '../review-contract'
import { websiteRequestSchema, websiteResponseSchema } from '../website-contract'
import { errorResponses, RequestTooLargeSchema } from './errors'

const result = z.object({
  runId: TypeIdSchema,
  status: z.literal('completed'),
  summary: reviewSummarySchema,
})
const report = result.extend({
  matched: z.number().int(),
  complete: z.boolean(),
  records: z.array(
    z.object({
      targetPath: z.string().optional(),
      historicalVotes: z.number().int().nonnegative().optional(),
      record: z.number().int(),
      sourceKey: z.string(),
      targetId: TypeIdSchema.nullable(),
      action: z.enum(['created', 'updated', 'unchanged']),
      match: z.enum(['matched', 'missing', 'changed']),
    })
  ),
})

export const reviewErrors = Object.fromEntries(
  Object.entries({
    400: 'Invalid selection or mapping. The details may identify a one-based record number.',
    404: 'The review expired or the selected resource is unavailable.',
    409: 'The source, destination or allowed limits conflict with this import.',
    412: 'The snapshot or destination is stale.',
  }).map(([status, description]) => [
    status,
    { description, content: { 'application/json': { schema: ErrorResponseSchema } } },
  ])
)

function responses(schema: z.ZodType, description: string) {
  return {
    200: { description, content: { 'application/json': { schema: z.object({ data: schema }) } } },
    ...errorResponses(403),
    ...reviewErrors,
    413: {
      description: 'The request or selection exceeds the size limit.',
      content: {
        'application/json': { schema: z.union([RequestTooLargeSchema, ErrorResponseSchema]) },
      },
    },
  }
}

const description =
  'Requires settings.manage and write:settings, plus authority for the destination and each included field. The issuing principal must still have access. A plan ID is the reserved import run ID.'
registerPath('/imports/plans', {
  post: {
    tags: ['Imports'],
    summary: 'Stage a reviewed import for one hour',
    description:
      description +
      ' Select up to 500 posts on one existing board, or draft articles in one category. Drafts also require help_center.manage and write:article, which includes read:article. The JSON body may be at most 4 MiB. Only the encrypted selection is staged.',
    requestBody: { required: true, content: { 'application/json': { schema: planInputSchema } } },
    responses: responses(
      reviewSummarySchema,
      'Preview with a snapshot digest and no customer writes'
    ),
  },
})
registerPath('/imports/websites', {
  post: {
    tags: ['Imports'],
    summary: 'Discover a public documentation site and stage static draft articles',
    description:
      description +
      ' Website drafts require help_center.manage and write:article, which includes read:article. The server reads a public HTTPS path, robots.txt and sitemap.xml without credentials. A single site review is limited to 25 URLs. Incomplete discovery returns a report without a plan. A workspace may start one discovery per minute.',
    requestBody: {
      required: true,
      content: { 'application/json': { schema: websiteRequestSchema } },
    },
    responses: responses(
      websiteResponseSchema,
      'Bounded inventory and optional encrypted draft review'
    ),
  },
})
registerPath('/imports/runs', {
  post: {
    tags: ['Imports'],
    summary: 'Apply the reviewed snapshot atomically',
    description:
      description +
      ' Reusing a completed plan returns its original receipt. A changed source or destination is refused.',
    requestBody: { required: true, content: { 'application/json': { schema: applyInputSchema } } },
    responses: responses(result, 'Committed receipt'),
  },
})
for (const [path, param, summary, schema] of [
  ['/imports/plans/{planId}', 'planId', 'Read a staged or completed review', reviewSummarySchema],
  ['/imports/runs/{runId}', 'runId', 'Read an import result', result],
  [
    '/imports/runs/{runId}/report',
    'runId',
    'Verify every original mapping against its destination',
    report,
  ],
] as const) {
  registerPath(path, {
    get: {
      tags: ['Imports'],
      summary,
      description,
      parameters: [{ in: 'path', name: param, required: true, schema: { type: 'string' } }],
      responses: responses(schema, summary),
    },
  })
}
