import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockHandleFileUploadRequest = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: (...a: unknown[]) => mockAuth(...a),
}))
vi.mock('@/lib/server/domains/files/files.upload', () => ({
  handleFileUploadRequest: (...a: unknown[]) => mockHandleFileUploadRequest(...a),
}))

import { Route } from '../index'

type Handler = (a: { request: Request }) => Promise<Response>
const handler = (): Handler =>
  (Route as unknown as { options: { server: { handlers: { POST: Handler } } } }).options.server
    .handlers.POST

const PRINCIPAL_ID = 'principal_01h455vb4pex5vsknk084sn02q'

/** What withApiKeyAuth resolves: a key whose authority is `permissions` under `scopes`. */
const key = (permissions: string[], scopes: string[] | null = null) => ({
  principalId: PRINCIPAL_ID,
  role: 'member',
  permissions: new Set(permissions),
  apiKey: { scopes },
})

const req = (body: BodyInit | null = new Uint8Array([1, 2, 3])) =>
  new Request('http://localhost/api/v1/files?name=a.png', { method: 'POST', body })

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth.mockResolvedValue(key(['conversation.reply']))
})

describe('POST /api/v1/files', () => {
  it('uploads as the key principal and says when an unattached file goes', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json(
        {
          fileId: 'file_01h455vb4pex5vsknk084sn02q',
          url: '/api/storage/files/a.png?read=sig',
          name: 'a.png',
          contentType: 'image/png',
          size: 3,
          family: 'image',
        },
        { status: 201 }
      )
    )

    const res = await handler()({ request: req() })

    // No single permission gates the route: the any-of check follows.
    expect(mockAuth).toHaveBeenCalledWith(expect.anything())
    expect(mockHandleFileUploadRequest).toHaveBeenCalledWith(expect.anything(), {
      source: 'api',
      uploadedById: PRINCIPAL_ID,
    })
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({
      data: {
        fileId: 'file_01h455vb4pex5vsknk084sn02q',
        url: '/api/storage/files/a.png?read=sig',
        name: 'a.png',
        contentType: 'image/png',
        size: 3,
        family: 'image',
        expiresAt: expect.any(String),
      },
    })
    const left = new Date(body.data.expiresAt).getTime() - Date.now()
    expect(left).toBeGreaterThan(24 * 3_600_000 - 5_000)
    expect(left).toBeLessThanOrEqual(24 * 3_600_000)
  })

  it.each([
    'conversation.reply',
    'ticket.create',
    'post.create',
    'post.edit',
    'comment.moderate',
    'comment.edit',
  ])('takes an upload from a key that holds only %s', async (permission) => {
    mockAuth.mockResolvedValue(key([permission]))
    mockHandleFileUploadRequest.mockResolvedValue(Response.json({}, { status: 201 }))
    expect((await handler()({ request: req() })).status).toBe(201)
  })

  it('refuses a key that holds none of them', async () => {
    mockAuth.mockResolvedValue(key(['post.view_private', 'post.set_status', 'conversation.view']))
    const res = await handler()({ request: req() })
    expect(res.status).toBe(403)
    expect(mockHandleFileUploadRequest).not.toHaveBeenCalled()
  })

  it('refuses a key that holds the permission but not the scope that carries it', async () => {
    mockAuth.mockResolvedValue(key(['post.create'], ['read:feedback']))
    expect((await handler()({ request: req() })).status).toBe(403)
    // The scope must belong to the same permission: chat scope, feedback permission.
    mockAuth.mockResolvedValue(key(['post.create'], ['write:chat']))
    expect((await handler()({ request: req() })).status).toBe(403)
    mockAuth.mockResolvedValue(key(['post.create'], ['write:feedback']))
    mockHandleFileUploadRequest.mockResolvedValue(Response.json({}, { status: 201 }))
    expect((await handler()({ request: req() })).status).toBe(201)
  })

  it('wraps a rejection reason into the v1 error envelope with the same status', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json({ error: 'Over 25 MB', reason: 'too_large' }, { status: 413 })
    )

    const res = await handler()({ request: req() })
    expect(res.status).toBe(413)
    const body = await res.json()
    expect(body.error.message).toBe('Over 25 MB')
  })

  it('wraps a blocked file type as a v1 error', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json({ error: 'File type not allowed', reason: 'blocked' }, { status: 415 })
    )

    const res = await handler()({ request: req() })
    expect(res.status).toBe(415)
    const body = await res.json()
    expect(body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE')
  })

  it('wraps a missing-name 400 with no reason field', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json({ error: 'Missing file name' }, { status: 400 })
    )

    const res = await handler()({ request: req() })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.message).toBe('Missing file name')
  })

  it('reports an unexpected storage failure as a server error', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json({ error: 'Upload failed' }, { status: 500 })
    )

    const res = await handler()({ request: req() })
    expect(res.status).toBe(500)
    expect((await res.json()).error.code).toBe('INTERNAL_ERROR')
  })

  it('wraps storage-unavailable as a 503', async () => {
    mockHandleFileUploadRequest.mockResolvedValue(
      Response.json({ error: 'File storage is not configured' }, { status: 503 })
    )

    const res = await handler()({ request: req() })
    expect(res.status).toBe(503)
    expect((await res.json()).error.code).toBe('SERVICE_UNAVAILABLE')
  })

  it('propagates an auth failure before touching the upload handler', async () => {
    const { ForbiddenError } = await import('@/lib/shared/errors')
    mockAuth.mockRejectedValue(new ForbiddenError('FORBIDDEN', 'nope'))

    const res = await handler()({ request: req() })
    expect(res.status).toBe(403)
    expect(mockHandleFileUploadRequest).not.toHaveBeenCalled()
  })
})
