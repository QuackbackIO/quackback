/**
 * A pipeline file (`files/…`) is always served through this route's proxy, so
 * its attachment, sandbox and nosniff headers apply even when S3_PROXY is off
 * and the request carries no `?proxy`: a stored text/html must never be a
 * redirect to the bucket, where the browser would open it as a page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockConfig = { s3Proxy: false }

const getS3Object = vi.fn(async (_key: string, _range?: string) => ({
  body: new Blob([new TextEncoder().encode('<html><script>alert(1)</script></html>')]).stream(),
  contentType: 'text/html',
  contentLength: 38,
}))

const generatePresignedGetUrl = vi.fn(
  async (_key: string, _expiresIn?: number, _downloadName?: string, _contentType?: string) =>
    'https://s3.example.com/presigned'
)

vi.mock('@/lib/server/config', () => ({ config: mockConfig }))
vi.mock('@/lib/server/storage/s3', () => ({
  isS3Usable: vi.fn(() => true),
  getStorageSigningSecret: vi.fn(() => 'test-secret'),
  isPublicStorageKey: vi.fn((key: string) => key.startsWith('logos/')),
  hasExpiringReadToken: vi.fn((key: string) => key.startsWith('files/')),
  verifyStorageReadToken: vi.fn(
    (_secret: string, _key: string, sig: string | null) => sig === 'ok'
  ),
  isPreNamespaceObject: vi.fn(async () => false),
  getS3Object,
  generatePresignedGetUrl,
  StorageUnavailableError: class StorageUnavailableError extends Error {},
}))

const { handleStorageGet } = await import('../$')

const get = (path: string) =>
  handleStorageGet({ request: new Request(`https://app.example.com${path}`) })

const FILE_KEY = 'files/2026/10/3f2b8c1e-1a2b-4c3d-9e8f-0123456789ab-page.html'

beforeEach(() => {
  mockConfig.s3Proxy = false
  getS3Object.mockClear()
  generatePresignedGetUrl.mockClear()
})

describe('GET /api/storage/files/…, without S3_PROXY and without ?proxy', () => {
  it('serves a stored text/html as a sandboxed download from this origin, with no redirect', async () => {
    const exp = Date.now() + 3_600_000
    const res = await get(`/api/storage/${FILE_KEY}?read=ok&exp=${exp}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('Location')).toBeNull()
    expect(res.headers.get('Content-Type')).toBe('text/html')
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="page.html"')
    expect(res.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'")
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(getS3Object).toHaveBeenCalledWith(FILE_KEY)
    expect(generatePresignedGetUrl).not.toHaveBeenCalled()
  })

  it('serves a stored PDF as a sandboxed download too, never inline from this origin', async () => {
    const pdfKey = 'files/2026/10/7a1c2d3e-1a2b-4c3d-9e8f-0123456789ab-report.pdf'
    const exp = Date.now() + 3_600_000
    getS3Object.mockResolvedValueOnce({
      body: new Blob([new TextEncoder().encode('%PDF-1.7\n')]).stream(),
      contentType: 'application/pdf',
      contentLength: 9,
    })
    // The second request is answered from the proxy cache, which carries the same headers.
    for (const round of ['first', 'cached']) {
      const res = await get(`/api/storage/${pdfKey}?read=ok&exp=${exp}`)
      expect(res.status, round).toBe(200)
      expect(res.headers.get('Location'), round).toBeNull()
      expect(res.headers.get('Content-Type'), round).toBe('application/pdf')
      expect(res.headers.get('Content-Disposition'), round).toBe(
        'attachment; filename="report.pdf"'
      )
      expect(res.headers.get('Content-Security-Policy'), round).toBe("sandbox; default-src 'none'")
      expect(res.headers.get('X-Content-Type-Options'), round).toBe('nosniff')
    }
    expect(getS3Object).toHaveBeenCalledTimes(1)
    expect(generatePresignedGetUrl).not.toHaveBeenCalled()
  })

  it('still serves a PDF under another prefix inline, as the brands do under S3_PROXY', async () => {
    getS3Object.mockResolvedValueOnce({
      body: new Blob([new TextEncoder().encode('%PDF-1.7\n')]).stream(),
      contentType: 'application/pdf',
      contentLength: 9,
    })
    const res = await get(
      '/api/storage/chat-files/2026/10/7a1c2d3e-1a2b-4c3d-9e8f-0123456789ab-other.pdf?read=ok&proxy=1'
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Content-Security-Policy')).toBeNull()
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  it('still requires the read capability', async () => {
    const res = await get(`/api/storage/${FILE_KEY}`)
    expect(res.status).toBe(403)
    expect(getS3Object).not.toHaveBeenCalled()
  })

  it('leaves every other prefix on its redirect', async () => {
    const res = await get('/api/storage/chat-files/2026/09/abc-page.html?read=ok')
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://s3.example.com/presigned')
    expect(getS3Object).not.toHaveBeenCalled()
  })
})
