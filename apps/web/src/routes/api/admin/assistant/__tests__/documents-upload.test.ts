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
  return {
    requireAuth: () => mockRequireAuth(),
    assertAnyPermission: actual.assertAnyPermission,
    assertPermission: actual.assertPermission,
  }
})

class FakeIngestError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code: string | null = null
  ) {
    super(message)
  }
}
type Sides = { agent: boolean; copilot: boolean }
/** Stored documents' availability, read by the route's early check and the service's locked one. */
const stored: Record<string, Sides> = {}
const mockCreate = vi.fn()
vi.mock('@/lib/server/domains/assistant/document-availability', () => ({
  getAssistantDocumentAvailability: async (id: string) => stored[id] ?? null,
}))
vi.mock('@/lib/server/domains/assistant/document.service', () => ({
  // Like the real service: a replaced document's availability goes to `authorize` first.
  createAssistantDocumentFromBytes: (input: {
    replaceId?: string
    authorize?: (current: Sides) => void
  }) => {
    if (input.replaceId) input.authorize?.(stored[input.replaceId])
    return mockCreate(input)
  },
  DocumentIngestError: FakeIngestError,
}))

const { handleDocumentUpload } = await import('../documents.upload')

const PDF = 'application/pdf'
const REPLACE_ID = createId('assistant_document')
const AGENT_DOC_ID = createId('assistant_document')
stored[REPLACE_ID] = { agent: false, copilot: true }
stored[AGENT_DOC_ID] = { agent: true, copilot: true }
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
    // Coded, so the uploader's row says why and offers no Retry.
    expect(await res.json()).toMatchObject({ ok: false, code: 'access_denied' })
    expect(req.bodyUsed).toBe(false)
    // The stream pulls once on its own to fill its queue; reading would pull again.
    expect(pulled).toBeLessThanOrEqual(1)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a malformed replace target as not found, before reading the body', async () => {
    const req = request(PDF_BYTES, { query: 'fileName=manual.pdf&replaceId=not-an-id' })
    const res = await handleDocumentUpload({ request: req })
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ ok: false, code: 'document_gone' })
    expect(req.bodyUsed).toBe(false)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a signed-out caller', async () => {
    mockRequireAuth.mockRejectedValue(new Error('Authentication required'))
    const res = await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ ok: false, code: 'access_denied' })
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
      availability: { agent: false, copilot: true },
      replaceId: REPLACE_ID,
      authorize: expect.any(Function),
    })
  })

  it('a teammate AI manager uploads to Copilot only by default', async () => {
    const res = await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(res.status).toBe(201)
    expect(mockCreate.mock.calls[0][0].availability).toEqual({ agent: false, copilot: true })
  })

  it('a holder of both uploads to both by default, or to what they ask for', async () => {
    mockRequireAuth.mockResolvedValue(authed(['ai.customer.manage', 'ai.teammate.manage']))
    await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(mockCreate.mock.calls[0][0].availability).toEqual({ agent: true, copilot: true })
    await handleDocumentUpload({
      request: request(PDF_BYTES, { query: 'fileName=a.pdf&agent=true&copilot=false' }),
    })
    expect(mockCreate.mock.calls[1][0].availability).toEqual({ agent: true, copilot: false })
  })

  it('refuses to put a document in front of customers without the customer AI permission', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, { query: 'fileName=a.pdf&agent=true&copilot=true' }),
    })
    expect(res.status).toBe(403)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses to replace the file of a document the Agent uses without the customer AI permission', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, { query: `fileName=a.pdf&replaceId=${AGENT_DOC_ID}` }),
    })
    expect(res.status).toBe(403)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a malformed availability', async () => {
    const res = await handleDocumentUpload({
      request: request(PDF_BYTES, { query: 'fileName=a.pdf&agent=yes' }),
    })
    expect(res.status).toBe(400)
    expect(mockCreate).not.toHaveBeenCalled()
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
    expect(await res.json()).toMatchObject({ ok: false, code: 'unsupported_type' })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('refuses a request with no file name', async () => {
    const res = await handleDocumentUpload({ request: request(PDF_BYTES, { query: '' }) })
    expect(res.status).toBe(400)
  })

  it("passes the service's refusal through as words and a code", async () => {
    mockCreate.mockRejectedValue(new FakeIngestError('Document not found.', 404, 'document_gone'))
    const res = await handleDocumentUpload({ request: request(PDF_BYTES) })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({
      ok: false,
      error: 'Document not found.',
      code: 'document_gone',
    })
  })
})
