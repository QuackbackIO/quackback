import { describe, expect, it } from 'vitest'
import '../schemas'
import { generateOpenAPISpec } from '../openapi'

type Operation = {
  description: string
  requestBody: {
    content: {
      'application/json': {
        schema: { properties: Record<string, { description?: string }>; required?: string[] }
      }
    }
  }
}

describe('comments OpenAPI contract', () => {
  it('documents the author and creation time overrides', () => {
    const create = generateOpenAPISpec().paths?.['/posts/{postId}/comments']
      ?.post as unknown as Operation
    const body = create.requestBody.content['application/json'].schema

    for (const field of ['authorPrincipalId', 'createdAt']) {
      expect(body.properties[field]?.description).toContain(
        'Requires an admin key with post.set_author'
      )
      expect(body.required).not.toContain(field)
    }
    expect(create.description).toContain('authorPrincipalId')
  })
})
