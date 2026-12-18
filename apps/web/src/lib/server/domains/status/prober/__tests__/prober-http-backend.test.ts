/**
 * The HTTP backend's own rules, without the app: where it may send the key,
 * what it sends, and what it does with a refusal.
 */
import { describe, expect, it, vi } from 'vitest'
import { createHttpBackend, parseProberApiUrl, ProberApiError } from '../prober-http-backend'

describe('the prober API URL', () => {
  it.each([
    'https://feedback.example.com',
    'https://feedback.example.com/',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://acme.localhost:3000',
  ])('accepts %s', (url) => {
    expect(() => parseProberApiUrl(url)).not.toThrow()
  })

  it.each([
    ['plain http to another host', 'http://feedback.example.com', /must be https/],
    ['credentials in the URL', 'https://user:pass@feedback.example.com', /credentials/],
    ['something that is not a URL', 'feedback.example.com', /not a URL/],
    ['another scheme', 'ftp://feedback.example.com', /must be https/],
  ])('refuses %s', (_, url, message) => {
    expect(() => parseProberApiUrl(url)).toThrow(message)
  })
})

describe('the HTTP backend', () => {
  it('sends its id and key, and throws on a refusal so the runtime tries again', async () => {
    const seen: Request[] = []
    const backend = createHttpBackend({
      apiUrl: 'https://feedback.example.com',
      sourceId: 'us-east',
      key: 'k'.repeat(64),
      owner: 'host:1',
      fetch: (async (url: string | URL, init?: RequestInit) => {
        seen.push(new Request(url, init))
        return Response.json({ error: 'unauthorized' }, { status: 401 })
      }) as typeof fetch,
    })
    const refused = await backend.lease.claim().catch((err: unknown) => err)
    expect(refused).toBeInstanceOf(ProberApiError)
    expect(refused).toMatchObject({ status: 401, code: 'unauthorized', method: 'lease' })
    expect(seen[0].url).toBe('https://feedback.example.com/api/internal/prober/lease')
    expect(seen[0].headers.get('authorization')).toBe(`Bearer ${'k'.repeat(64)}`)
    expect(seen[0].headers.get('x-quackback-prober-source')).toBe('us-east')
    expect(await seen[0].json()).toEqual({ op: 'claim', owner: 'host:1' })
  })

  it('writes no verdict for a workspace whose shard it does not hold', async () => {
    const fetcher = vi.fn()
    const backend = createHttpBackend({
      apiUrl: 'https://feedback.example.com',
      sourceId: 'us-east',
      key: 'k'.repeat(64),
      owner: 'host:1',
      fetch: fetcher as unknown as typeof fetch,
    })
    const result = await backend.recordSourceVerdict('__single__', {
      componentId: 'status_component_01h455vb4pex5vsknk084sn02q' as never,
      sourceId: 'us-east',
      verdict: 'down',
      epoch: 1,
      configRevision: 0,
      observedAt: new Date(),
      firstFailedAt: new Date(),
      rootCause: 'HTTP 503',
      sample: null,
      leaseLive: true,
    })
    expect(result).toEqual({ written: false, reason: 'stale_epoch' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
