import { describe, it, expect } from 'vitest'
import { redactUrl, bodyExcerpt, buildProbeSample, SAMPLE_EXCERPT_BYTES } from '../probe-sample'

describe('redactUrl', () => {
  it('removes userinfo and the fragment and redacts query values', () => {
    expect(redactUrl('https://user:pa55@acme.example.com:8443/health?token=abc&x=1#frag')).toBe(
      'https://acme.example.com:8443/health?token=redacted&x=redacted'
    )
  })

  it('leaves a URL without a query alone', () => {
    expect(redactUrl('http://acme.example.com/status')).toBe('http://acme.example.com/status')
  })

  it('resolves a relative URL against the base', () => {
    expect(redactUrl('/next?sig=abc', 'https://acme.example.com/start')).toBe(
      'https://acme.example.com/next?sig=redacted'
    )
  })

  it('returns an empty string for something that is not a URL', () => {
    expect(redactUrl('not a url')).toBe('')
  })
})

describe('bodyExcerpt', () => {
  it('keeps at most 1 KiB', () => {
    const excerpt = bodyExcerpt(Buffer.from('a'.repeat(5000)))
    expect(Buffer.byteLength(excerpt)).toBe(SAMPLE_EXCERPT_BYTES)
  })

  it('never cuts a multi-byte character in half', () => {
    // 1023 ASCII bytes then a 3-byte character straddling the 1 KiB boundary.
    const body = Buffer.from(`${'a'.repeat(1023)}€tail`)
    const excerpt = bodyExcerpt(body)
    expect(excerpt).toBe('a'.repeat(1023))
    expect(excerpt.includes('�')).toBe(false)
  })
})

describe('buildProbeSample', () => {
  it('keeps only allowlisted response headers and never request headers', () => {
    const sample = buildProbeSample({
      method: 'GET',
      url: 'https://acme.example.com/health?key=s3cret',
      statusLine: 'HTTP/1.1 200 OK',
      responseHeaders: {
        'content-type': 'text/plain',
        'set-cookie': ['session=abc'],
        server: 'acme',
        'x-internal-token': 'abc',
        location: 'https://user:pw@acme.example.com/next?sig=abc',
      },
      body: Buffer.from('hello'),
      secrets: [],
    })
    expect(sample).toEqual({
      method: 'GET',
      url: 'https://acme.example.com/health?key=redacted',
      statusLine: 'HTTP/1.1 200 OK',
      headers: {
        'content-type': 'text/plain',
        server: 'acme',
        location: 'https://acme.example.com/next?sig=redacted',
      },
      bodyExcerpt: 'hello',
    })
    expect(JSON.stringify(sample)).not.toContain('session=abc')
  })

  it('scrubs secret header values a target echoes back', () => {
    const sample = buildProbeSample({
      method: 'POST',
      url: 'https://acme.example.com/echo',
      statusLine: 'HTTP/1.1 200 OK',
      responseHeaders: { server: 'echo Bearer tok_123456' },
      body: Buffer.from('{"authorization":"Bearer tok_123456"}'),
      secrets: ['Bearer tok_123456'],
    })
    expect(JSON.stringify(sample)).not.toContain('tok_123456')
    expect(sample.bodyExcerpt).toBe('{"authorization":"[redacted]"}')
  })
})
