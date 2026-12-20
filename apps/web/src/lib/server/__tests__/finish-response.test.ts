// @vitest-environment node
/**
 * The last step before a response leaves the process, applied by the server
 * entry to the framework's final response.
 */
import { describe, it, expect, vi } from 'vitest'
import zlib from 'node:zlib'
import { finishResponse } from '../finish-response'
import { onResponseBodyEnd } from '../response-hooks'
import { noteDocumentNonce } from '../document-nonce'

const build = vi.hoisted(() => ({ production: true }))

vi.mock('@/lib/server/config', () => ({
  config: {
    baseUrl: 'https://acme.example',
    productAnalytics: null,
    s3Endpoint: 'http://files.acme.example:9000',
    s3PublicUrl: undefined,
    userContentUrl: undefined,
  },
  isProduction: () => build.production,
}))

const html = '<!doctype html><html><body>' + '<p>hello</p>'.repeat(300) + '</body></html>'
const htmlResponse = () => new Response(html, { headers: { 'content-type': 'text/html' } })
const request = (acceptEncoding?: string) =>
  new Request('http://localhost/', {
    headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {},
  })

describe('finishResponse', () => {
  it('adds the default security headers and keeps the ones the route set', async () => {
    const page = await finishResponse(request(), htmlResponse())
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
    expect(page.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(page.headers.get('strict-transport-security')).toBe('max-age=86400')
    expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")

    const framed = new Response(html, {
      headers: {
        'content-type': 'text/html',
        'content-security-policy': 'frame-ancestors *',
        'referrer-policy': 'no-referrer',
      },
    })
    const sent = await finishResponse(new Request('http://localhost/widget'), framed)
    expect(sent.headers.get('content-security-policy')).toBe('frame-ancestors *')
    expect(sent.headers.get('referrer-policy')).toBe('no-referrer')
    expect(sent.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it("names a rendered document's nonce in a report-only policy, and only there", async () => {
    const document = htmlResponse()
    noteDocumentNonce(document, 'n0nce')
    const sent = await finishResponse(request('br'), document)
    const policy = sent.headers.get('content-security-policy-report-only')
    expect(policy).toContain("script-src 'self' 'nonce-n0nce'")
    expect(policy).toContain('http://files.acme.example:9000')
    // The scripts the app loads from elsewhere are named, so they are not reported.
    expect(policy).toContain('https://feedback.quackback.io')
    expect(policy).toContain('https://static.zdassets.com')
    // Nothing is enforced beyond the framing rule.
    expect(sent.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")

    const plain = await finishResponse(request(), htmlResponse())
    expect(plain.headers.has('content-security-policy-report-only')).toBe(false)
  })

  it('sends no document policy from a development build, whose own scripts carry no nonce', async () => {
    build.production = false
    try {
      const document = htmlResponse()
      noteDocumentNonce(document, 'n0nce')
      const sent = await finishResponse(request(), document)
      expect(sent.headers.has('content-security-policy-report-only')).toBe(false)
      expect(sent.headers.get('content-security-policy')).toBe("frame-ancestors 'self'")
    } finally {
      build.production = true
    }
  })

  it('compresses for a client that accepts it', async () => {
    const sent = await finishResponse(request('br'), htmlResponse())
    expect(sent.headers.get('content-encoding')).toBe('br')
    const body = Buffer.from(await sent.arrayBuffer())
    expect(zlib.brotliDecompressSync(body).toString()).toBe(html)
  })

  it('runs a body-end hook once the body has ended, and not before', async () => {
    let finish!: () => void
    const ended = new Promise<void>((resolve) => (finish = resolve))
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(html.slice(0, 2000)))
        await ended
        controller.enqueue(encoder.encode(html.slice(2000)))
        controller.close()
      },
    })
    const response = new Response(body, { headers: { 'content-type': 'text/html' } })
    const hook = vi.fn()
    onResponseBodyEnd(response, hook)

    const sent = await finishResponse(request('br'), response)
    const reading = sent.arrayBuffer()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(hook).not.toHaveBeenCalled()

    finish()
    await reading
    expect(hook).toHaveBeenCalledTimes(1)
  })

  it('leaves the body unencoded when compression is switched off', async () => {
    process.env.QUACKBACK_COMPRESSION = 'off'
    try {
      const response = htmlResponse()
      const sent = await finishResponse(request('br'), response)
      expect(sent).toBe(response)
      expect(sent.headers.get('content-encoding')).toBeNull()
    } finally {
      delete process.env.QUACKBACK_COMPRESSION
    }
  })

  it('returns the response itself when there is nothing to do', async () => {
    // Never compressed, so there is nothing to encode and nothing to vary.
    const response = new Response(html, { headers: { 'content-type': 'image/png' } })
    expect(await finishResponse(request(), response)).toBe(response)
  })
})
