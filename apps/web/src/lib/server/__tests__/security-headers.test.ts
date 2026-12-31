// @vitest-environment node
/**
 * The default security headers: what each kind of response gets, and that a
 * header the route set is never replaced.
 */
import { describe, it, expect } from 'vitest'
import {
  SELF_FRAMING_POLICY,
  defaultSecurityHeaders,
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
