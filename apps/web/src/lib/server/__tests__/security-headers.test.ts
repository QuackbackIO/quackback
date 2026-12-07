// @vitest-environment node
/**
 * The default security headers: what each kind of response gets, and that a
 * header the route set is never replaced.
 */
import { describe, it, expect } from 'vitest'
import {
  SELF_FRAMING_POLICY,
  analyticsScriptOrigins,
  defaultSecurityHeaders,
  documentContentPolicy,
  isFramedPath,
  withDefaultHeaders,
} from '../security-headers'

const html = 'text/html; charset=utf-8'

describe('defaultSecurityHeaders', () => {
  it('gives every response the two plain headers', () => {
    const headers = defaultSecurityHeaders({
      pathname: '/api/v1/posts',
      contentType: 'application/json',
      https: false,
    })
    expect(headers).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    })
  })

  it('sends Strict-Transport-Security only for an https base URL', () => {
    const base = { pathname: '/admin', contentType: html }
    expect(defaultSecurityHeaders({ ...base, https: false })).not.toHaveProperty(
      'Strict-Transport-Security'
    )
    expect(defaultSecurityHeaders({ ...base, https: true })['Strict-Transport-Security']).toBe(
      'max-age=86400'
    )
  })

  it('lets an HTML page be framed by its own origin only', () => {
    const headers = defaultSecurityHeaders({ pathname: '/admin', contentType: html, https: false })
    expect(headers['Content-Security-Policy']).toBe(SELF_FRAMING_POLICY)
    expect(headers).not.toHaveProperty('X-Frame-Options')
  })

  it('sets no framing rule on a response that is not HTML', () => {
    for (const contentType of ['application/json', 'application/pdf', 'image/png', null]) {
      const headers = defaultSecurityHeaders({ pathname: '/api/x', contentType, https: false })
      expect(headers).not.toHaveProperty('Content-Security-Policy')
    }
  })

  it.each(['/widget', '/widget/', '/widget/support', '/apps', '/apps/zendesk/sidebar'])(
    'sets no framing rule on the embeddable page %s',
    (pathname) => {
      const headers = defaultSecurityHeaders({ pathname, contentType: html, https: true })
      expect(headers).not.toHaveProperty('Content-Security-Policy')
      expect(headers).not.toHaveProperty('X-Frame-Options')
      expect(headers['X-Content-Type-Options']).toBe('nosniff')
    }
  )

  it('treats only whole path segments as embeddable', () => {
    expect(isFramedPath('/widgets')).toBe(false)
    expect(isFramedPath('/apps-list')).toBe(false)
    expect(isFramedPath('/admin/widget')).toBe(false)
  })

  it('adds the report-only document policy to a rendered document only', () => {
    const base = { pathname: '/admin', https: false }
    const documentPolicy = { nonce: 'abc123' }
    const document = defaultSecurityHeaders({ ...base, contentType: html, documentPolicy })
    expect(document['Content-Security-Policy-Report-Only']).toContain("'nonce-abc123'")
    // The enforced policy stays the framing rule alone.
    expect(document['Content-Security-Policy']).toBe(SELF_FRAMING_POLICY)

    expect(defaultSecurityHeaders({ ...base, contentType: html })).not.toHaveProperty(
      'Content-Security-Policy-Report-Only'
    )
    expect(
      defaultSecurityHeaders({ ...base, contentType: 'application/json', documentPolicy })
    ).not.toHaveProperty('Content-Security-Policy-Report-Only')
  })

  it('gives an embeddable document the report-only policy without a framing rule', () => {
    const headers = defaultSecurityHeaders({
      pathname: '/widget',
      contentType: html,
      https: false,
      documentPolicy: { nonce: 'n' },
    })
    expect(headers['Content-Security-Policy-Report-Only']).toContain("'nonce-n'")
    expect(headers['Content-Security-Policy-Report-Only']).not.toContain('frame-ancestors')
    expect(headers).not.toHaveProperty('Content-Security-Policy')
  })
})

describe('documentContentPolicy', () => {
  const directive = (policy: string, name: string) =>
    policy
      .split('; ')
      .find((part) => part.startsWith(`${name} `))
      ?.slice(name.length + 1)

  it('allows scripts from this origin and the nonce, never inline ones', () => {
    const policy = documentContentPolicy({ nonce: 'r4nd0m' })
    expect(directive(policy, 'script-src')).toBe("'self' 'nonce-r4nd0m' 'unsafe-eval'")
    expect(directive(policy, 'default-src')).toBe("'self'")
    expect(directive(policy, 'object-src')).toBe("'none'")
    expect(directive(policy, 'base-uri')).toBe("'self'")
  })

  it('names the configured script and content origins', () => {
    const policy = documentContentPolicy({
      nonce: 'n',
      scriptOrigins: ['https://analytics.example.com'],
      contentOrigins: ['http://files.acme.example:9000'],
    })
    expect(directive(policy, 'script-src')).toBe(
      "'self' 'nonce-n' 'unsafe-eval' https://analytics.example.com"
    )
    expect(directive(policy, 'img-src')).toContain('http://files.acme.example:9000')
    expect(directive(policy, 'connect-src')).toContain('http://files.acme.example:9000')
    // A content origin is never a script origin.
    expect(directive(policy, 'script-src')).not.toContain('files.acme.example')
  })

  it('sets no framing rule and has no empty directive', () => {
    const policy = documentContentPolicy({ nonce: 'n' })
    expect(policy).not.toContain('frame-ancestors')
    for (const part of policy.split('; ')) expect(part).toMatch(/^[a-z-]+ \S/)
    expect(policy).not.toMatch(/\s{2,}|\s;/)
  })
})

describe('analyticsScriptOrigins', () => {
  it('is empty without a host', () => {
    expect(analyticsScriptOrigins(null)).toEqual([])
    expect(analyticsScriptOrigins('not a url')).toEqual([])
  })

  it('is the origin of a proxy host', () => {
    expect(analyticsScriptOrigins('https://t.acme.example/ingest')).toEqual([
      'https://t.acme.example',
    ])
  })

  it('adds the assets twin of a regional host', () => {
    expect(analyticsScriptOrigins('https://eu.i.analytics.example')).toEqual([
      'https://eu.i.analytics.example',
      'https://eu-assets.i.analytics.example',
    ])
  })
})

describe('withDefaultHeaders', () => {
  const defaults = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': SELF_FRAMING_POLICY,
  }

  it('sets the missing headers on the same response', () => {
    const response = new Response('ok')
    const sent = withDefaultHeaders(response, defaults)
    expect(sent).toBe(response)
    expect(sent.headers.get('x-content-type-options')).toBe('nosniff')
    expect(sent.headers.get('content-security-policy')).toBe(SELF_FRAMING_POLICY)
  })

  it('keeps every header the route set, whatever its case', () => {
    const response = new Response('file', {
      headers: {
        'content-security-policy': "default-src 'none'; sandbox",
        'REFERRER-POLICY': 'no-referrer',
      },
    })
    const sent = withDefaultHeaders(response, defaults)
    expect(sent.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(sent.headers.get('referrer-policy')).toBe('no-referrer')
    expect(sent.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('rebuilds a response whose headers cannot be changed, around the same body', async () => {
    // A redirect made by Response.redirect has immutable headers.
    const redirect = Response.redirect('https://acme.example/next', 302)
    const sent = withDefaultHeaders(redirect, defaults)
    expect(sent.status).toBe(302)
    expect(sent.headers.get('location')).toBe('https://acme.example/next')
    expect(sent.headers.get('x-content-type-options')).toBe('nosniff')

    const frozen = new Response('body', { status: 201, headers: { 'x-kept': '1' } })
    Object.defineProperty(frozen.headers, 'set', {
      value: () => {
        throw new TypeError('immutable')
      },
    })
    const rebuilt = withDefaultHeaders(frozen, defaults)
    expect(rebuilt).not.toBe(frozen)
    expect(rebuilt.status).toBe(201)
    expect(rebuilt.headers.get('x-kept')).toBe('1')
    expect(rebuilt.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    expect(await rebuilt.text()).toBe('body')
  })

  it('hands back the same response when nothing is missing', () => {
    const response = new Response('ok', { headers: defaults })
    expect(withDefaultHeaders(response, defaults)).toBe(response)
  })
})
