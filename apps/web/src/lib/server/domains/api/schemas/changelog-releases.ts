import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, ErrorResponseSchema } from '../openapi'
import { releaseSchema } from '../release-contract'
import { errorResponses } from './errors'

registerPath('/changelog/releases', {
  post: {
    tags: ['Changelog'],
    summary: 'Publish a changelog release once per workspace and release key',
    description:
      'Requires changelog.manage and write:changelog. A new repository@tag publishes immediately. By default, eligible subscribers may receive email and in-app notifications. Set notify to false to skip both and the changelog.published event, including its webhooks. Identical retries return the original receipt even after later edits or deletion. A different title, body or notification choice conflicts. Supply Markdown text without images.',
    requestBody: { required: true, content: { 'application/json': { schema: releaseSchema } } },
    responses: {
      200: {
        description: 'Original publication receipt',
        content: {
          'application/json': {
            schema: z.object({
              data: z.object({
                id: TypeIdSchema,
                publishedAt: z.iso.datetime(),
                payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
              }),
            }),
          },
        },
      },
      ...errorResponses(400, 403),
      409: {
        description: 'A different payload owns the release key',
        content: { 'application/json': { schema: ErrorResponseSchema } },
      },
      412: {
        description: 'Workspace identity mismatch',
        content: { 'application/json': { schema: ErrorResponseSchema } },
      },
      413: {
        description: 'Body exceeds 1 MiB',
        content: { 'application/json': { schema: ErrorResponseSchema } },
      },
    },
  },
})
