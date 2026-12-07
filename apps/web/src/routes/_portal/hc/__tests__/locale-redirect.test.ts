import { describe, expect, it } from 'vitest'
import { isNotFound, isRedirect } from '@tanstack/react-router'

const { Route } = await import('../$locale')

type BeforeLoadFn = (ctx: {
  params: { locale: string }
  location: { pathname: string; searchStr: string }
  context: { settings: { helpCenterConfig: unknown } }
}) => void

const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoadFn

/** A help center whose main language moved from English to German, with French added. */
const settings = {
  helpCenterConfig: { locales: { default: 'de', additional: ['fr'], chrome: {} } },
}

function run(pathname: string, searchStr = ''): unknown {
  const locale = pathname.split('/')[2]
  try {
    beforeLoad({ params: { locale }, location: { pathname, searchStr }, context: { settings } })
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

  it('still 404s a segment that is not a language', () => {
    expect(isNotFound(run('/hc/zzz/articles/1-billing'))).toBe(true)
  })
})
