/**
 * The direct upload route (installs without object storage): permission
 * before any byte is read, the 50 MB limit both on the declared length and
 * on the streamed body, the type check, and the hand-off to the document
 * service with the caller as uploader.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createId } from '@quackback/ids'

const mockRequireAuth = vi.fn()
vi.mock('@/lib/server/functions/auth-helpers', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/functions/auth-helpers')>(
    '@/lib/server/functions/auth-helpers'
  )
  return { requireAuth: () => mockRequireAuth(), assertAnyPermission: actual.assertAnyPermission }
})

class FakeIngestError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message)
  }
}
const mockCreate = vi.fn()
vi.mock('@/lib/server/domains/assistant/document.service', () => ({
  createAssistantDocumentFromBytes: (input: unknown) => mockCreate(input),
  DocumentIngestError: FakeIngestError,
}))

const { handleDocumentUpload } = await import('../documents.upload')

const PDF = 'application/pdf'
const REPLACE_ID = createId('assistant_document')
const LIMIT = 50 * 1024 * 1024
const PDF_BYTES = new Uint8Array(Buffer.from('%PDF-1.7\n%%EOF', 'latin1'))

function authed(permissions: string[]) {
  return {
    scope: 'dashboard',
    permissions,
    principal: { id: 'principal_uploader', role: 'member' },
  }
}

function request(
  body: BodyInit,
  options: { type?: string; query?: string; headers?: Record<string, string> } = {}
) {
  return new Request(
    `http://localhost/api/admin/assistant/documents/upload?${options.query ?? 'fileName=manual.pdf'}`,
    {
      method: 'POST',
      body,
      headers: { 'Content-Type': options.type ?? PDF, ...options.headers },
      // A streamed body needs half-duplex in undici.
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit
  )
}

/** A body with no declared length, so only the streamed count can stop it. */
function streamOf(total: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1024 * 1024)
  chunk.set(PDF_BYTES)
  let sent = 0
  return new ReadableStream({
    pull(controller) {
      if (sent >= total) return controller.close()
      const size = Math.min(chunk.byteLength, total - sent)
      controller.enqueue(chunk.subarray(0, size))
      sent += size
    },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAuth.mockResolvedValue(authed(['ai.teammate.manage']))
  mockCreate.mockResolvedValue({
    id: 'assistant_document_1',
    title: 'manual',
    status: 'processing',
    fileVersion: 1,
  })
})

describe('POST /api/admin/assistant/documents/upload', () => {
  it('refuses a caller without an AI permission, without reading the body', async () => {
    mockRequireAuth.mockResolvedValue(authed(['post.view']))
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(PDF_BYTES)
        controller.close()
      },
    })
    const req = request(body)
    const res = await handleDocumentUpload({ request: req })
    expect(res.status).toBe(403)
    expect(req.bodyUsed).toBe(false)
    // The stream pulls once on its own to fill its queue; reading would pull again.
    expect(pulled).toBeLessThanOrEqual(1)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a malformed replace target as not found, before reading the body', async () => {
    const req = request(PDF_BYTES, { query: 'fileName=manual.pdf&replaceId=not-an-id' })
    const res = await handleDocumentUpload({ request: req })
    expect(res.status).toBe(404)
    expect(req.bodyUsed).toBe(false)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a signed-out caller', async () => {
    mockRequireAuth.mockRejectedValue(new Error('Authentication required'))
    const res = await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(res.status).toBe(403)
  })

  it('stores a file and answers with the processing document', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, {
        query: `fileName=manual.pdf&title=Product%20manual&replaceId=${REPLACE_ID}`,
      }),
    })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({
      ok: true,
      document: { id: 'assistant_document_1', status: 'processing' },
    })
    expect(mockCreate).toHaveBeenCalledWith({
      title: 'Product manual',
      fileName: 'manual.pdf',
      mimeType: PDF,
      bytes: PDF_BYTES,
      createdById: 'principal_uploader',
      replaceId: REPLACE_ID,
    })
  })

  it('refuses a declared length over 50 MB at once', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, { headers: { 'Content-Length': String(LIMIT + 1) } }),
    })
    expect(res.status).toBe(413)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('stops a streamed body as soon as it passes 50 MB', async () => {
    const res = await handleDocumentUpload({ request: request(streamOf(LIMIT + 1)) })
    expect(res.status).toBe(413)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('accepts a streamed body of exactly 50 MB', async () => {
    const res = await handleDocumentUpload({ request: request(streamOf(LIMIT)) })
    expect(res.status).toBe(201)
    expect(mockCreate.mock.calls[0][0].bytes.byteLength).toBe(LIMIT)
  })

  it('refuses a type that is not PDF or Word', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, { type: 'image/png' }),
    })
    expect(res.status).toBe(415)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a request with no file name', async () => {
    const res = await handleDocumentUpload({ request: request(PDF_BYTES, { query: '' }) })
    expect(res.status).toBe(400)
  })

  it("passes the service's refusal through as words", async () => {
    mockCreate.mockRejectedValue(new FakeIngestError('Document not found.', 404))
    const res = await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ ok: false, error: 'Document not found.' })
  })
})
