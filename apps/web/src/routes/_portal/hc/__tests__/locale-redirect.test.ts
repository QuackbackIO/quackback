import { describe, expect, it } from 'vitest'
import { isNotFound, isRedirect } from '@tanstack/react-router'

const { Route } = await import('../$locale')

type BeforeLoadFn = (ctx: {
  params: { locale: string }
  location: { pathname: string; href: string; searchStr: string }
  context: { settings: { helpCenterConfig: unknown } }
}) => void

const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoadFn

/** A help center whose main language moved from English to German, with French and Brazilian Portuguese added. */
const settings = {
  helpCenterConfig: { locales: { default: 'de', additional: ['fr', 'pt-br'], chrome: {} } },
}

const withOpen = (open?: string[]) => ({
  helpCenterConfig: { locales: { ...settings.helpCenterConfig.locales, open } },
})

/**
 * Run the check on a request for `href` as it arrives, still percent-encoded.
 * The router hands routes the encoded `href` and a decoded `pathname`.
 */
function run(href: string, searchStr = '', open?: string[]): unknown {
  const pathname = decodeURI(href)
  const locale = pathname.split('/')[2]
  try {
    beforeLoad({
      params: { locale },
      location: { pathname, href: `${href}${searchStr}`, searchStr },
      context: { settings: withOpen(open) },
    })
  } catch (thrown) {
    return thrown
  }
  return undefined
}

function redirectHref(thrown: unknown): { href: unknown; statusCode: unknown } {
  expect(isRedirect(thrown)).toBe(true)
  const { href, statusCode } = (thrown as { options: { href?: string; statusCode?: number } })
    .options
  return { href, statusCode }
}

function redirectResponse(thrown: unknown): Response {
  expect(isRedirect(thrown)).toBe(true)
  return thrown as Response
}

describe('/hc/{locale} language check', () => {
  it('opens the main language and every extra language', () => {
    expect(run('/hc/de/articles/1-billing')).toBeUndefined()
    expect(run('/hc/fr/articles/1-billing')).toBeUndefined()
  })

  it('sends an old link in a language the help center no longer offers to the main language', () => {
    expect(redirectHref(run('/hc/en/articles/1-billing', '?ref=mail'))).toEqual({
      href: '/hc/de/articles/1-billing?ref=mail',
      statusCode: 301,
    })
    expect(redirectHref(run('/hc/en/collections/2-billing-cat'))).toEqual({
      href: '/hc/de/collections/2-billing-cat',
      statusCode: 301,
    })
  })

  it("sends the old language's homepage to the main homepage", () => {
    expect(redirectHref(run('/hc/en'))).toEqual({ href: '/hc', statusCode: 301 })
    expect(redirectHref(run('/hc/en/'))).toEqual({ href: '/hc', statusCode: 301 })
  })

  it('keeps the rest of the address encoded, as it arrived', () => {
    expect(redirectHref(run('/hc/en/articles/1-%E4%BD%BF%E3%81%84%E6%96%B9')).href).toBe(
      '/hc/de/articles/1-%E4%BD%BF%E3%81%84%E6%96%B9'
    )
    expect(redirectHref(run('/hc/en/articles/1-r%C3%BCckgabe')).href).toBe(
      '/hc/de/articles/1-r%C3%BCckgabe'
    )
    expect(redirectHref(run('/hc/en/articles/1-a%20b')).href).toBe('/hc/de/articles/1-a%20b')
    expect(redirectHref(run('/hc/en/articles/1-100%25')).href).toBe('/hc/de/articles/1-100%25')
  })

  it('drops the language segment however it was written', () => {
    expect(redirectHref(run('/hc/%65n/articles/1-billing')).href).toBe('/hc/de/articles/1-billing')
  })

  it('can be sent as a Location header whatever the address holds', () => {
    const response = redirectResponse(run('/hc/en/articles/1-%E4%BD%A0', '?q=%E4%BD%A0'))
    expect(response.headers.get('Location')).toBe('/hc/de/articles/1-%E4%BD%A0?q=%E4%BD%A0')
  })

  it('opens another regional form of the language when the help center offers one', () => {
    expect(redirectHref(run('/hc/pt-pt/articles/1-conta')).href).toBe('/hc/pt-br/articles/1-conta')
    expect(redirectHref(run('/hc/pt-pt')).href).toBe('/hc/pt-br')
  })

  it('lets browsers and shared caches keep the redirect only briefly', () => {
    const cacheControl = redirectResponse(run('/hc/en/articles/1-billing')).headers.get(
      'Cache-Control'
    )
    expect(cacheControl).toMatch(/max-age=\d+/)
    expect(cacheControl).not.toMatch(/immutable/)
  })

  it('sends a language whose pages are not open yet to the main language', () => {
    expect(redirectHref(run('/hc/fr/articles/1-billing', '', ['pt-br'])).href).toBe(
      '/hc/de/articles/1-billing'
    )
    expect(run('/hc/pt-br/articles/1-billing', '', ['pt-br'])).toBeUndefined()
  })

  it('still 404s a segment that is not a language', () => {
    expect(isNotFound(run('/hc/zzz/articles/1-billing'))).toBe(true)
  })
})
