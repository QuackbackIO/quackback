import { afterEach, describe, expect, it, vi } from 'vitest'

const start = vi.fn()
const confirm = vi.fn()
const send = vi.fn()

vi.mock('@/lib/server/functions/assistant-documents', () => ({
  startAssistantDocumentUploadFn: (input: unknown) => start(input),
  confirmAssistantDocumentUploadFn: (input: unknown) => confirm(input),
}))
vi.mock('../upload-request', () => ({
  sendUploadRequest: (request: unknown) => send(request),
}))

import { uploadKnowledgeDocument } from '../document-upload'

const PDF = 'application/pdf'
const file = new File([new Uint8Array(2048)], 'Admin guide.pdf', { type: PDF })

afterEach(() => {
  start.mockReset()
  confirm.mockReset()
  send.mockReset()
})

describe('uploadKnowledgeDocument', () => {
  it('signed upload: asks where, PUTs the file with its type, then confirms that key', async () => {
    start.mockResolvedValue({
      ok: true,
      mode: 'presigned',
      uploadUrl: 'https://storage.test/put',
      key: 'assistant-documents/k1',
      ticket: 't1',
    })
    send.mockImplementation(async (request: { onProgress?: (f: number) => void }) => {
      request.onProgress?.(0.5)
      return { status: 200, json: null }
    })
    confirm.mockResolvedValue({ ok: true, document: { id: 'd1' } })
    const progress: number[] = []

    const result = await uploadKnowledgeDocument({
      file,
      mimeType: PDF,
      onProgress: (f) => progress.push(f),
    })

    expect(result).toEqual({ ok: true })
    // No availability: the server puts a new document on every assistant the uploader manages.
    expect(start).toHaveBeenCalledWith({
      data: { fileName: 'Admin guide.pdf', mimeType: PDF, byteSize: 2048, replaceId: undefined },
    })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        url: 'https://storage.test/put',
        body: file,
        contentType: PDF,
      })
    )
    expect(confirm).toHaveBeenCalledWith({
      data: {
        key: 'assistant-documents/k1',
        ticket: 't1',
        fileName: 'Admin guide.pdf',
        mimeType: PDF,
        replaceId: undefined,
      },
    })
    expect(progress).toEqual([0.5])
  })

  it('direct upload: POSTs the raw file to the route with its name and the document it replaces', async () => {
    start.mockResolvedValue({
      ok: true,
      mode: 'direct',
      uploadUrl: '/api/admin/assistant/documents/upload',
    })
    send.mockResolvedValue({ status: 201, json: { ok: true, document: { id: 'd1' } } })

    const result = await uploadKnowledgeDocument({ file, mimeType: PDF, replaceId: 'doc_9' })

    expect(result).toEqual({ ok: true })
    expect(start).toHaveBeenCalledWith({
      data: { fileName: 'Admin guide.pdf', mimeType: PDF, byteSize: 2048, replaceId: 'doc_9' },
    })
    const request = send.mock.calls[0][0] as { method: string; url: string; contentType: string }
    expect(request.method).toBe('POST')
    const url = new URL(request.url, 'https://app.test')
    expect(url.pathname).toBe('/api/admin/assistant/documents/upload')
    expect(url.searchParams.get('fileName')).toBe('Admin guide.pdf')
    expect(url.searchParams.get('replaceId')).toBe('doc_9')
    // Availability is all-or-nothing on the route; it is left to the server's default.
    expect(url.searchParams.has('agent')).toBe(false)
    expect(url.searchParams.has('copilot')).toBe(false)
    expect(request.contentType).toBe(PDF)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('stops before any byte moves when the server refuses the start', async () => {
    start.mockResolvedValue({
      ok: false,
      error: 'The file is too large. The limit is 50 MB.',
      code: 'too_large',
    })
    const result = await uploadKnowledgeDocument({ file, mimeType: PDF })
    expect(result).toEqual({
      ok: false,
      error: 'The file is too large. The limit is 50 MB.',
      code: 'too_large',
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('reports a refused direct upload, and never confirms a failed PUT', async () => {
    start.mockResolvedValueOnce({ ok: true, mode: 'direct', uploadUrl: '/u' })
    send.mockResolvedValueOnce({
      status: 413,
      json: { ok: false, error: 'Too big', code: 'too_large' },
    })
    expect(await uploadKnowledgeDocument({ file, mimeType: PDF })).toEqual({
      ok: false,
      error: 'Too big',
      code: 'too_large',
    })

    start.mockResolvedValueOnce({
      ok: true,
      mode: 'presigned',
      uploadUrl: '/p',
      key: 'k',
      ticket: 't',
    })
    send.mockResolvedValueOnce({ status: 500, json: null })
    expect(await uploadKnowledgeDocument({ file, mimeType: PDF })).toEqual({
      ok: false,
      error: null,
      code: null,
    })

    // Local storage reads the bytes and says why it refused them.
    start.mockResolvedValueOnce({
      ok: true,
      mode: 'presigned',
      uploadUrl: '/p',
      key: 'k',
      ticket: 't',
    })
    send.mockResolvedValueOnce({
      status: 400,
      json: { error: 'File content does not match its type', code: 'unsupported_type' },
    })
    expect(await uploadKnowledgeDocument({ file, mimeType: PDF })).toEqual({
      ok: false,
      error: 'File content does not match its type',
      code: 'unsupported_type',
    })
    expect(confirm).not.toHaveBeenCalled()
  })
})
