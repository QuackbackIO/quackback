// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_REQUEST_BODY_LIMIT,
  PUBLIC_REQUEST_BODY_LIMIT,
  UPLOAD_IDLE_TIMEOUT_SECONDS,
  limitRequestBody,
  type LimitedRequest,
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
    for (const path of [
      '/_serverFn/abc',
      '/api/v1/posts',
      '/',
      '/api/admin/assistant/copilot',
      '/api/v1/ai/snippets',
    ]) {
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
      ['/api/v1/ai/documents/doc_1/file', KNOWLEDGE_DOCUMENT_MAX_BYTES],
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
    // Where a route refuses an oversized body in its own words, the ceiling
    // sits above the route's cap so that answer is the one the caller gets.
    for (const [path, cap] of [
      ['/api/chat/email/inbound', MAX_EMAIL_WEBHOOK_BODY_BYTES],
      ['/api/v1/ai/documents', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/admin/assistant/documents/upload', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/storage/knowledge/doc.pdf', KNOWLEDGE_DOCUMENT_MAX_BYTES],
      ['/api/import', MAX_REQUEST_SIZE],
      ['/api/mcp', MCP_MAX_REQUEST_BYTES],
      ['/api/internal/prober/flush', Math.max(...Object.values(PROBER_API_MAX_BODY_BYTES))],
    ] as const) {
      expect(requestBodyLimit(path), path).toBeGreaterThan(cap)
    }
  })
})

describe('limitRequestBody', () => {
  it('refuses a declared length over the limit without reading the body', async () => {
    const request = declaredRequest('/api/widget/identify', PUBLIC_REQUEST_BODY_LIMIT + 1)
    const result = await limitRequestBody(request)
    expect(result).toBeInstanceOf(Response)
    const response = result as Response
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'Request body too large',
      code: 'REQUEST_TOO_LARGE',
    })
    expect(request.bodyUsed).toBe(false)
  })

  it('passes a declared length at the limit through as the same request', async () => {
    const request = declaredRequest('/api/widget/identify', PUBLIC_REQUEST_BODY_LIMIT)
    const result = await limitRequestBody(request)
    expect(result).not.toBeInstanceOf(Response)
    expect((result as { request: Request }).request).toBe(request)
  })

  it('judges the same length by the path it is sent to', async () => {
    const size = PUBLIC_REQUEST_BODY_LIMIT + 1
    const refuses = async (path: string, bytes: number) =>
      (await limitRequestBody(declaredRequest(path, bytes))) instanceof Response
    expect(await refuses('/api/auth/sign-in/email', size)).toBe(true)
    expect(await refuses('/_serverFn/abc', size)).toBe(false)
    expect(await refuses('/api/widget/upload', size)).toBe(false)
    expect(await refuses('/_serverFn/abc', DEFAULT_REQUEST_BODY_LIMIT + 1)).toBe(true)
  })

  it('leaves requests without a body alone', async () => {
    const get = new Request('http://acme.example/api/widget/session')
    expect(((await limitRequestBody(get)) as { request: Request }).request).toBe(get)
    const emptyPost = new Request('http://acme.example/api/widget/session', { method: 'POST' })
    expect(((await limitRequestBody(emptyPost)) as { request: Request }).request).toBe(emptyPost)
  })

  describe('a body that declares no usable length, on a path within the default limit', () => {
    it('is refused past the limit before any handler, without draining it', async () => {
      for (const header of [undefined, 'abc', '-5', '1e3']) {
        const { request, pulled } = chunkedRequest('/api/widget/identify', 64, 64 * 1024)
        if (header !== undefined) request.headers.set('content-length', header)
        const result = await limitRequestBody(request)
        expect(result, String(header)).toBeInstanceOf(Response)
        expect((result as Response).status).toBe(413)
        // 1 MB is 16 chunks; the read stops at the chunk that crosses it
        // rather than draining all 64.
        expect(pulled.count).toBeLessThan(24)
      }
    })

    it('is handed on whole when within the limit, with the peer address', async () => {
      const { request } = chunkedRequest('/api/widget/identify', 4, 1024)
      request.headers.set('x-request-id', 'abc')
      Object.defineProperty(request, 'ip', { enumerable: true, get: () => '203.0.113.7' })
      const limited = (await limitRequestBody(request)) as LimitedRequest
      expect(limited.request).not.toBe(request)
      expect(limited.request.method).toBe('POST')
      expect(limited.request.url).toBe(request.url)
      expect(limited.request.headers.get('x-request-id')).toBe('abc')
      expect((limited.request as unknown as { ip: string }).ip).toBe('203.0.113.7')
      expect((await limited.request.text()).length).toBe(4096)
      expect(limited.exceeded()).toBe(false)
    })

    it('accepts a body of exactly the limit', async () => {
      const { request } = chunkedRequest('/api/widget/identify', 16, 64 * 1024)
      const limited = (await limitRequestBody(request)) as LimitedRequest
      expect((await limited.request.arrayBuffer()).byteLength).toBe(PUBLIC_REQUEST_BODY_LIMIT)
    })
  })

  describe('a body that declares no length, on a path with a larger limit', () => {
    it('is not read until the handler reads it', async () => {
      const { request, pulled } = chunkedRequest('/api/import', 4, 1024)
      const limited = (await limitRequestBody(request)) as LimitedRequest
      expect(pulled.count).toBeLessThanOrEqual(1)
      expect((await limited.request.text()).length).toBe(4096)
      expect(limited.exceeded()).toBe(false)
    })

    it('fails its stream past the limit and says so', async () => {
      // 12 MB against the 11 MB import limit.
      const { request, pulled } = chunkedRequest('/api/import', 48, 256 * 1024)
      Object.defineProperty(request, 'ip', { enumerable: true, get: () => '203.0.113.7' })
      const limited = (await limitRequestBody(request)) as LimitedRequest
      expect((limited.request as unknown as { ip: string }).ip).toBe('203.0.113.7')
      expect(limited.exceeded()).toBe(false)
      await expect(limited.request.text()).rejects.toThrow(/exceeds 11534336 bytes/)
      expect(limited.exceeded()).toBe(true)
      expect(pulled.count).toBeLessThan(48)
    })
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

  it('does not run the handler for an undeclared body over a default-sized limit', async () => {
    const handle = vi.fn(async () => new Response('ok'))
    const { request } = chunkedRequest('/_serverFn/abc', 80, 64 * 1024)
    const response = await withRequestBodyLimit(request, handle)
    expect(response.status).toBe(413)
    expect(handle).not.toHaveBeenCalled()
  })

  it('answers 413 when the handler turns the failed read into its own error', async () => {
    const { request } = chunkedRequest('/api/import', 48, 256 * 1024)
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
    const { request } = chunkedRequest('/api/import', 48, 256 * 1024)
    const response = await withRequestBodyLimit(request, async (limited) => {
      return Response.json(await limited.json())
    })
    expect(response.status).toBe(413)
  })

  it('returns the handler response for a body within the limit', async () => {
    for (const path of ['/api/widget/identify', '/api/import']) {
      const { request } = chunkedRequest(path, 2, 8)
      const response = await withRequestBodyLimit(request, async (limited) => {
        return new Response(await limited.text())
      })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('a'.repeat(16))
    }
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

describe('slow uploads', () => {
  function withServer(request: Request) {
    const timeout = vi.fn()
    Object.defineProperty(request, 'runtime', { value: { bun: { server: { timeout } } } })
    return { request, timeout }
  }

  it.each([
    '/api/portal/upload',
    '/api/portal/files',
    '/api/widget/upload',
    '/api/widget/files',
    '/api/upload/image',
    '/api/v1/files',
    '/api/storage/uploads/a.png',
    '/api/import',
    '/api/chat/email/inbound',
  ])('gives %s longer to send its body', async (path) => {
    const declared = withServer(declaredRequest(path, 1))
    await limitRequestBody(declared.request)
    expect(declared.timeout).toHaveBeenCalledExactlyOnceWith(
      declared.request,
      UPLOAD_IDLE_TIMEOUT_SECONDS
    )
    const chunked = withServer(chunkedRequest(path, 1, 1).request)
    await limitRequestBody(chunked.request)
    expect(chunked.timeout).toHaveBeenCalledExactlyOnceWith(
      chunked.request,
      UPLOAD_IDLE_TIMEOUT_SECONDS
    )
  })

  it('keeps the default for ordinary and public requests', async () => {
    for (const path of ['/api/widget/identify', '/api/auth/sign-in/email', '/api/v1/posts']) {
      const { request, timeout } = withServer(declaredRequest(path, 1))
      await limitRequestBody(request)
      expect(timeout).not.toHaveBeenCalled()
    }
  })
})
