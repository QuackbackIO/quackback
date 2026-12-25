import type { ZodOpenApiResponsesObject } from 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema } from '../openapi'
import { errorResponses } from './errors'
import { PrincipalIdSchema } from './common'

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
interface ResourceOperation {
  summary: string
  description?: string
  body?: z.ZodType
  optionalBody?: boolean
  binary?: boolean
  query?: z.ZodObject
  data: z.ZodType
  created?: boolean
  errors?: ZodOpenApiResponsesObject
  notFound?: { description: string; schema: z.ZodType }
}

/** The body and query schemas come from the handler's own validator. */
export function resource(
  path: string,
  tag: string,
  operations: Partial<Record<Method, ResourceOperation>>
) {
  const pathTypes: Record<string, z.ZodType> = {
    principalId: PrincipalIdSchema,
    operationId: z.uuid(),
    locale: z.string().min(2),
    slug: z.string().min(1),
  }
  const params = Object.fromEntries(
    [...path.matchAll(/\{(\w+)\}/g)].map((m) => [m[1]!, pathTypes[m[1]!] ?? TypeIdSchema])
  )
  for (const [method, op] of Object.entries(operations)) {
    const status = op.created ? 201 : 200
    const envelope = z.object({ data: op.data })
    const schema = op.query?.shape.cursor
      ? envelope.extend({
          meta: z.object({
            pagination: z.object({ cursor: z.string().nullable(), hasMore: z.boolean() }),
          }),
        })
      : envelope
    registerPath(path, {
      [method]: {
        tags: [tag],
        summary: op.summary,
        description: op.description,
        requestParams: {
          ...(Object.keys(params).length ? { path: z.object(params) } : {}),
          ...(op.query ? { query: op.query } : {}),
        },
        ...(op.binary
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/octet-stream': {
                    schema: { type: 'string' as const, format: 'binary' },
                  },
                },
              },
            }
          : {}),
        ...(op.body
          ? {
              requestBody: {
                required: !op.optionalBody,
                content: { 'application/json': { schema: op.body } },
              },
            }
          : {}),
        responses: {
          [status]: { description: op.summary, content: { 'application/json': { schema } } },
          ...errorResponses(400, 403, 404, 409),
          ...op.errors,
          ...(op.notFound
            ? {
                404: {
                  description: op.notFound.description,
                  content: { 'application/json': { schema: op.notFound.schema } },
                },
              }
            : {}),
        },
      },
    })
  }
}
