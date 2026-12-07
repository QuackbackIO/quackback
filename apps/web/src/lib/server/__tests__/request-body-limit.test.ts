import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_REQUEST_BODY_LIMIT,
  PUBLIC_REQUEST_BODY_LIMIT,
  limitRequestBody,
  requestBodyLimit,
  withRequestBodyLimit,
} from '../request-body-limit'
import { MAX_WEBHOOK_BODY_BYTES } from '@/lib/server/utils/read-body'
import { MAX_EMAIL_WEBHOOK_BODY_BYTES } from '@/lib/server/domains/conversation/email-webhook-handler'
import { MCP_MAX_REQUEST_BYTES } from '@/lib/server/mcp/tools/files'
import { PROBER_API_MAX_BODY_BYTES } from '@/lib/server/domains/status/prober/prober-api-wire'
import { KNOWLEDGE_DOCUMENT_MAX_BYTES } from '@/lib/shared/assistant/knowledge-documents'
import { MAX_VIDEO_ATTACHMENT_BYTES } from '@/lib/shared/files/file-types'
import { MAX_VIDEO_FILE_SIZE } from '@/lib/server/storage/s3'
import { MAX_REQUEST_SIZE } from '@/routes/api/import/index'

const MB = 1024 * 1024

/** A POST with no Content-Length whose body arrives as `chunks` chunks of `size` bytes. */
function chunkedRequest(path: string, chunks: number, size: number) {
  let sent = 0
  const pulled = { count: 0 }
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled.count++
      if (sent++ < chunks) controller.enqueue(new Uint8Array(size).fill(0x61))
      else controller.close()
    },
  })
  const request = new Request(`http://acme.example${path}`, {
    method: 'POST',
    body: stream,
    // @ts-expect-error duplex is required for a streamed request body
    duplex: 'half',
  })
  return { request, pulled }
}

function declaredRequest(path: string, declared: number, body = 'x') {
  return new Request(`http://acme.example${path}`, {
    method: 'POST',
    headers: { 'content-length': String(declared) },
    body,
  })
}

describe('requestBodyLimit', () => {
  it('gives public endpoints the public limit', () => {
    for (const path of [
      '/api/auth/sign-in/email',
      '/api/auth/oauth2/register',
      '/api/auth/portal-signin',
      '/api/widget/identify',
      '/api/widget/kb-ask',
      '/api/widget/install-context',
      '/api/integrations/github/webhook',
      '/api/integrations/slack/hooks/events',
      '/api/chat/email/events',
      '/api/track',
      '/api/devices',
    ]) {
      expect(requestBodyLimit(path), path).toBe(PUBLIC_REQUEST_BODY_LIMIT)
    }
  })

  it('gives every other path the default limit', () => {
    for (const path of ['/_serverFn/abc', '/api/v1/posts', '/', '/api/internal/job-wake']) {
      expect(requestBodyLimit(path), path).toBe(DEFAULT_REQUEST_BODY_LIMIT)
    }
  })

  it('matches an exact path with or without a trailing slash, and nothing longer', () => {
    expect(requestBodyLimit('/api/import')).toBe(11 * MB)
    expect(requestBodyLimit('/api/import/')).toBe(11 * MB)
    expect(requestBodyLimit('/api/import/runs/1')).toBe(DEFAULT_REQUEST_BODY_LIMIT)
    expect(requestBodyLimit('/api/widget/uploads')).toBe(PUBLIC_REQUEST_BODY_LIMIT)
  })

  it('never undercuts the size a route accepts by its own rule', () => {
    const multipartFraming = 64 * 1024
    const floors: Array<[string, number]> = [
      ['/api/upload/image', MAX_VIDEO_FILE_SIZE + multipartFraming],
      ['/api/portal/upload', MAX_VIDEO_FILE_SIZE + multipartFraming],
      ['/api/widget/upload', MAX_VIDEO_FILE_SIZE + multipartFraming],
      ['/api/upload/file', MAX_VIDEO_ATTACHMENT_BYTES],
      ['/api/portal/files', MAX_VIDEO_ATTACHMENT_BYTES],
      ['/api/widget/files', MAX_VIDEO_ATTACHMENT_BYTES],
      ['/api/v1/files', MAX_VIDEO_ATTACHMENT_BYTES],
      ['/api/storage/knowledge/doc.pdf', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/admin/assistant/documents/upload', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/v1/ai/documents', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/import', MAX_REQUEST_SIZE],
      ['/api/chat/email/inbound', MAX_EMAIL_WEBHOOK_BODY_BYTES],
      ['/api/mcp', MCP_MAX_REQUEST_BYTES],
      ['/api/integrations/github/webhook', MAX_WEBHOOK_BODY_BYTES],
      ['/api/integrations/slack/hooks/events', MAX_WEBHOOK_BODY_BYTES],
      ['/api/chat/email/events', 256 * 1024],
      ['/api/internal/prober/flush', Math.max(...Object.values(PROBER_API_MAX_BODY_BYTES))],
    ]
    for (const [path, floor] of floors) {
      expect(requestBodyLimit(path), path).toBeGreaterThanOrEqual(floor)
    }
  })
})

describe('limitRequestBody', () => {
  it('refuses a declared length over the limit without reading the body', async () => {
    const request = declaredRequest('/api/widget/identify', PUBLIC_REQUEST_BODY_LIMIT + 1)
    const result = limitRequestBody(request)
    expect(result).toBeInstanceOf(Response)
    const response = result as Response
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'Request body too large',
      code: 'REQUEST_TOO_LARGE',
    })
    expect(request.bodyUsed).toBe(false)
  })

  it('passes a declared length at the limit through as the same request', () => {
    const request = declaredRequest('/api/widget/identify', PUBLIC_REQUEST_BODY_LIMIT)
    const result = limitRequestBody(request)
    expect(result).not.toBeInstanceOf(Response)
    expect((result as { request: Request }).request).toBe(request)
  })

  it('judges the same length by the path it is sent to', () => {
    const size = PUBLIC_REQUEST_BODY_LIMIT + 1
    expect(limitRequestBody(declaredRequest('/api/auth/sign-in/email', size))).toBeInstanceOf(
      Response
    )
    expect(limitRequestBody(declaredRequest('/_serverFn/abc', size))).not.toBeInstanceOf(Response)
    expect(limitRequestBody(declaredRequest('/api/widget/upload', size))).not.toBeInstanceOf(
      Response
    )
    expect(
      limitRequestBody(declaredRequest('/_serverFn/abc', DEFAULT_REQUEST_BODY_LIMIT + 1))
    ).toBeInstanceOf(Response)
  })

  it('leaves requests without a body alone', () => {
    const get = new Request('http://acme.example/api/widget/session')
    expect((limitRequestBody(get) as { request: Request }).request).toBe(get)
    const emptyPost = new Request('http://acme.example/api/widget/session', { method: 'POST' })
    expect((limitRequestBody(emptyPost) as { request: Request }).request).toBe(emptyPost)
  })

  it('counts a body that declares no usable length and fails its stream past the limit', async () => {
    for (const header of [undefined, 'abc', '-5', '1e3']) {
      const { request, pulled } = chunkedRequest('/api/widget/identify', 64, 64 * 1024)
      if (header !== undefined) request.headers.set('content-length', header)
      const result = limitRequestBody(request)
      expect(result).not.toBeInstanceOf(Response)
      const limited = result as { request: Request; exceeded: () => boolean }
      expect(limited.exceeded()).toBe(false)
      await expect(limited.request.text()).rejects.toThrow(/exceeds 1048576 bytes/)
      expect(limited.exceeded()).toBe(true)
      // 1 MB is 16 chunks; the read stops at the chunk that crosses it rather
      // than draining all 64.
      expect(pulled.count).toBeLessThan(24)
    }
  })

  it('hands a counted body within the limit on whole, with the peer address', async () => {
    const { request } = chunkedRequest('/api/widget/identify', 4, 1024)
    Object.defineProperty(request, 'ip', { enumerable: true, get: () => '203.0.113.7' })
    const limited = limitRequestBody(request) as { request: Request; exceeded: () => boolean }
    expect(limited.request).not.toBe(request)
    expect(limited.request.method).toBe('POST')
    expect(limited.request.url).toBe(request.url)
    expect((limited.request as unknown as { ip: string }).ip).toBe('203.0.113.7')
    expect((await limited.request.text()).length).toBe(4096)
    expect(limited.exceeded()).toBe(false)
  })
})

describe('withRequestBodyLimit', () => {
  it('does not run the handler for a declared length over the limit', async () => {
    const handle = vi.fn(async () => new Response('ok'))
    const response = await withRequestBodyLimit(
      declaredRequest('/api/widget/identify', 2 * MB),
      handle
    )
    expect(response.status).toBe(413)
    expect(handle).not.toHaveBeenCalled()
  })

  it('answers 413 when the handler turns the failed read into its own error', async () => {
    const { request } = chunkedRequest('/api/widget/identify', 64, 64 * 1024)
    const response = await withRequestBodyLimit(request, async (limited) => {
      try {
        return Response.json(await limited.json())
      } catch {
        return Response.json({ error: 'Invalid request body' }, { status: 400 })
      }
    })
    expect(response.status).toBe(413)
  })

  it('answers 413 when the failed read escapes the handler', async () => {
    const { request } = chunkedRequest('/_serverFn/abc', 80, 64 * 1024)
    const response = await withRequestBodyLimit(request, async (limited) => {
      return Response.json(await limited.json())
    })
    expect(response.status).toBe(413)
  })

  it('returns the handler response for a body within the limit', async () => {
    const { request } = chunkedRequest('/api/widget/identify', 2, 8)
    const response = await withRequestBodyLimit(request, async (limited) => {
      return new Response(await limited.text())
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('a'.repeat(16))
  })

  it('rethrows a handler failure that the limit did not cause', async () => {
    const request = declaredRequest('/api/widget/identify', 1)
    await expect(
      withRequestBodyLimit(request, async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
  })
})
