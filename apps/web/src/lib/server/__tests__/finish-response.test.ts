// @vitest-environment node
/**
 * The last step before a response leaves the process, applied by the server
 * entry to the framework's final response.
 */
import { describe, it, expect, vi } from 'vitest'
import zlib from 'node:zlib'
import { finishResponse } from '../finish-response'
import { onResponseBodyEnd } from '../response-hooks'

vi.mock('@/lib/server/config', () => ({ config: { baseUrl: 'https://acme.example' } }))

const html = '<!doctype html><html><body>' + '<p>hello</p>'.repeat(300) + '</body></html>'
const htmlResponse = () => new Response(html, { headers: { 'content-type': 'text/html' } })
function request(acceptEncoding?: string, connection?: string): Request {
  const req = new Request('http://localhost/')
  if (acceptEncoding) req.headers.set('accept-encoding', acceptEncoding)
  if (connection) req.headers.set('connection', connection)
  return req
}

describe('finishResponse', () => {
  it.each(['close', 'CLOSE', 'keep-alive, ClOsE , other', 'close, other'])(
    'announces the close for Connection: %s even after compression',
    async (connection) => {
      const sent = await finishResponse(request('br', connection), htmlResponse())
      expect(sent.headers.get('connection')).toBe('close')
      expect(sent.headers.get('content-encoding')).toBe('br')
      await sent.arrayBuffer()
    }
  )

  it.each(['keep-alive', 'x-close, close-later', 'disclose'])(
    'leaves the connection alone for Connection: %s',
    async (connection) => {
      const sent = await finishResponse(request(undefined, connection), htmlResponse())
      expect(sent.headers.has('connection')).toBe(false)
    }
  )

  it.each([200, 503])('announces the close on a %i health response', async (status) => {
    const req = new Request('http://localhost/api/health', { headers: { connection: 'close' } })
    const sent = await finishResponse(req, Response.json({ ok: status === 200 }, { status }))
    expect(sent.status).toBe(status)
    expect(sent.headers.get('connection')).toBe('close')
  })

  it('announces the close on an immutable redirect', async () => {
    const req = request(undefined, 'close')
    const sent = await finishResponse(req, Response.redirect('http://localhost/next', 302))
    expect(sent.headers.get('connection')).toBe('close')
    expect(sent.status).toBe(302)
    expect(sent.headers.get('location')).toBe('http://localhost/next')
  })

  it('announces the close without replacing a streamed download', async () => {
    const req = request(undefined, 'close')
    const file = new Response(new ReadableStream(), {
      status: 206,
      headers: { 'content-type': 'application/octet-stream' },
    })
    const sent = await finishResponse(req, file)
    expect(sent).toBe(file)
    expect(sent.headers.get('connection')).toBe('close')
    expect(sent.bodyUsed).toBe(false)
  })

  it('keeps the connection header the route set and leaves event streams alone', async () => {
    const req = request(undefined, 'close')
    const explicit = new Response('ok', { headers: { Connection: 'keep-alive' } })
    expect((await finishResponse(req, explicit)).headers.get('connection')).toBe('keep-alive')
    const events = new Response(new ReadableStream(), {
      headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' },
    })
    expect((await finishResponse(req, events)).headers.has('connection')).toBe(false)
  })

  it('leaves WebSocket upgrades alone', async () => {
    const req = request(undefined, 'Upgrade, close')
    req.headers.set('upgrade', 'websocket')
    const sent = await finishResponse(req, new Response(null))
    expect(sent.headers.has('connection')).toBe(false)
  })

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
      const sent = await finishResponse(request('br', 'close'), response)
      expect(sent).toBe(response)
      expect(sent.headers.get('connection')).toBe('close')
      expect(sent.headers.get('content-encoding')).toBeNull()
    } finally {
      delete process.env.QUACKBACK_COMPRESSION
    }
  })

  it('returns the response itself when there is nothing to do', async () => {
    // Never compressed, so there is nothing to encode and nothing to vary.
    const response = new Response(html, { headers: { 'content-type': 'image/png' } })
    expect(await finishResponse(request(), response)).toBe(response)
    expect(response.headers.has('connection')).toBe(false)
  })
})
