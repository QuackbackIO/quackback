import { describe, expect, it } from 'vitest'
import '../schemas'
import { generateOpenAPISpec } from '../openapi'

describe('files OpenAPI contract', () => {
  const spec = generateOpenAPISpec()
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  const paths = spec.paths as any
  type Loose = typeof paths
  const components = (spec as unknown as { components: Loose }).components
  const resolve = (schema: Loose): Loose =>
    schema?.$ref ? components.schemas[schema.$ref.split('/').pop()] : schema

  it('registers the file upload route', () => {
    expect(paths['/files']).toHaveProperty('post')
  })

  it('never uses an em dash in the upload route description (public docs)', () => {
    expect(paths['/files'].post.description).not.toContain('—')
  })

  it('explains attachments on the upload route: two steps, the 24 hour wait, stable checked links', () => {
    const text: string = paths['/files'].post.description
    expect(text).toContain('**Attachments.**')
    expect(text).toContain('two steps')
    expect(text).toContain('24 hours')
    expect(text).toContain('FILE_EXPIRED')
    expect(text).toMatch(/never expires/)
    expect(text).toMatch(/checked/)
  })

  it('says when an unattached upload goes, and that its url is a temporary preview', () => {
    const file = resolve(
      paths['/files'].post.responses['201'].content['application/json'].schema.properties.data
    )
    expect(file.required).toContain('expiresAt')
    expect(file.properties.url.description).toMatch(/temporary preview/i)
  })

  it('documents the 403 a key without any of the upload permissions gets', () => {
    expect(paths['/files'].post.responses).toHaveProperty('403')
  })

  it.each([
    ['500', 'INTERNAL_ERROR'],
    ['503', 'SERVICE_UNAVAILABLE'],
  ])('documents the %s upload error', (status, code) => {
    const response = paths['/files'].post.responses[status]
    const schema = resolve(response.content['application/json'].schema)
    expect(schema.required).toContain('error')
    const error = resolve(schema.properties.error)
    expect(error.required.sort()).toEqual(['code', 'message'])
    expect(error.properties.code.const).toBe(code)
    expect(error.properties.requestId.type).toBe('string')
  })

  it('names every permission the upload takes', async () => {
    const { FILE_UPLOAD_PERMISSIONS } = await import('@/lib/shared/files/upload-permissions')
    for (const permission of FILE_UPLOAD_PERMISSIONS) {
      expect(paths['/files'].post.description).toContain(permission)
    }
  })

  it('has one Attachment component, with the fields a read returns and no expiry', () => {
    const attachment = components.schemas.Attachment
    expect(Object.keys(attachment.properties).sort()).toEqual([
      'contentType',
      'family',
      'fileId',
      'name',
      'size',
      'url',
    ])
    expect(attachment.required.sort()).toEqual(Object.keys(attachment.properties).sort())
    expect(attachment.properties.url.description).toMatch(/does not expire/)
  })

  it('returns attachments on every posts read and write, by reference to that component', () => {
    const ref = { $ref: '#/components/schemas/Attachment' }
    const data = (path: string, method: string, status: string) =>
      resolve(
        paths[path][method].responses[status].content['application/json'].schema.properties.data
      )
    const list = data('/posts', 'get', '200')
    expect(resolve(list.items).properties.attachments.items).toEqual(ref)
    for (const [path, method, status] of [
      ['/posts', 'post', '201'],
      ['/posts/{postId}', 'get', '200'],
      ['/posts/{postId}', 'patch', '200'],
    ] as const) {
      const post = data(path, method, status)
      expect(post.properties.attachments.items, `${method} ${path}`).toEqual(ref)
      expect(post.required, `${method} ${path}`).toContain('attachments')
    }
  })

  it('takes attachments on post create and update as file ids only, at most 10', () => {
    for (const [path, method] of [
      ['/posts', 'post'],
      ['/posts/{postId}', 'patch'],
    ] as const) {
      const body = resolve(paths[path][method].requestBody.content['application/json'].schema)
      const refs = body.properties.attachments
      expect(refs.maxItems, `${method} ${path}`).toBe(10)
      expect(Object.keys(resolve(refs.items).properties), `${method} ${path}`).toEqual(['fileId'])
      expect(body.required ?? [], `${method} ${path}`).not.toContain('attachments')
    }
  })
  it('returns attachments on every comments read and write, by reference to that component', () => {
    const ref = { $ref: '#/components/schemas/Attachment' }
    const data = (path: string, method: string, status: string) =>
      resolve(
        paths[path][method].responses[status].content['application/json'].schema.properties.data
      )
    for (const [path, method, status] of [
      ['/posts/{postId}/comments', 'post', '201'],
      ['/comments/{commentId}', 'get', '200'],
      ['/comments/{commentId}', 'patch', '200'],
    ] as const) {
      const comment = data(path, method, status)
      expect(comment.properties.attachments.items, `${method} ${path}`).toEqual(ref)
      expect(comment.required, `${method} ${path}`).toContain('attachments')
    }
    // The threaded list, replies included: one recursive item.
    const item = resolve(data('/posts/{postId}/comments', 'get', '200').items)
    expect(item.properties.attachments.items).toEqual(ref)
    expect(item.required).toContain('attachments')
  })

  it('takes attachments on comment create and update as file ids only, at most 10', () => {
    for (const [path, method] of [
      ['/posts/{postId}/comments', 'post'],
      ['/comments/{commentId}', 'patch'],
    ] as const) {
      const body = resolve(paths[path][method].requestBody.content['application/json'].schema)
      const refs = body.properties.attachments
      expect(refs.maxItems, `${method} ${path}`).toBe(10)
      expect(Object.keys(resolve(refs.items).properties), `${method} ${path}`).toEqual(['fileId'])
      expect(body.required ?? [], `${method} ${path}`).not.toContain('attachments')
      expect(refs.description, `${method} ${path}`).not.toContain('\u2014')
    }
    // An update still needs the comment's words.
    const patch = resolve(
      paths['/comments/{commentId}'].patch.requestBody.content['application/json'].schema
    )
    expect(patch.required).toContain('content')
  })
})
