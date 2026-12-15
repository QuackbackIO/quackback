/**
 * A roadmap column in a request body leaves out what the server sets (the ids
 * and timestamps), so a client generated from the spec does not have to send
 * them. The column in a response still carries them.
 */
import { describe, expect, it } from 'vitest'

type JsonSchema = {
  $ref?: string
  type?: string | string[]
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  required?: string[]
}
type Operation = {
  requestBody?: { content: { 'application/json': { schema: JsonSchema } } }
  responses: Record<string, { content?: { 'application/json': { schema: JsonSchema } } }>
}
type Spec = {
  paths: Record<string, Record<string, Operation>>
  components?: { schemas?: Record<string, JsonSchema> }
}

async function loadSpec(): Promise<Spec> {
  const { generateOpenAPISpec } = await import('../openapi')
  await import('../schemas')
  return generateOpenAPISpec() as unknown as Spec
}

function resolve(spec: Spec, schema: JsonSchema): JsonSchema {
  let current = schema
  while (current.$ref) {
    const name = current.$ref.split('/').pop() ?? ''
    const target = spec.components?.schemas?.[name]
    if (!target) throw new Error(`Unresolved ${current.$ref}`)
    current = target
  }
  return current
}

function requestBody(spec: Spec, path: string, method: string): JsonSchema {
  const op = spec.paths[path]?.[method]
  if (!op?.requestBody) throw new Error(`No request body for ${method.toUpperCase()} ${path}`)
  return resolve(spec, op.requestBody.content['application/json'].schema)
}

function columnsItem(spec: Spec, body: JsonSchema): JsonSchema {
  const columns = body.properties?.columns
  if (!columns) throw new Error('No columns property')
  return resolve(spec, resolve(spec, columns).items ?? {})
}

const SERVER_SET = ['createdAt', 'updatedAt', 'roadmapId']

describe('roadmap columns in the OpenAPI spec', () => {
  it('does not ask for server-set fields in request bodies', async () => {
    const spec = await loadSpec()
    const columns = {
      'POST /roadmaps': columnsItem(spec, requestBody(spec, '/roadmaps', 'post')),
      'PATCH /roadmaps/{roadmapId}': columnsItem(
        spec,
        requestBody(spec, '/roadmaps/{roadmapId}', 'patch')
      ),
      'POST /roadmaps/{roadmapId}/columns': requestBody(
        spec,
        '/roadmaps/{roadmapId}/columns',
        'post'
      ),
    }
    for (const [operation, column] of Object.entries(columns)) {
      expect(column.properties?.statusId, operation).toBeDefined()
      for (const field of SERVER_SET) {
        expect(column.properties?.[field], `${operation} ${field}`).toBeUndefined()
        expect(column.required ?? [], `${operation} ${field}`).not.toContain(field)
      }
      expect(column.required ?? [], operation).not.toContain('id')
    }
  })

  it('still returns the timestamps on a created column', async () => {
    const spec = await loadSpec()
    const response = spec.paths['/roadmaps/{roadmapId}/columns'].post.responses['201']
    const body = resolve(spec, response.content!['application/json'].schema)
    const column = resolve(spec, body.properties?.data ?? {})
    expect(column.required).toEqual(expect.arrayContaining(['id', 'createdAt', 'updatedAt']))
  })
})
