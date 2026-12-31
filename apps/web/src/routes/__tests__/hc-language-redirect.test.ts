/**
 * Where `/hc/{language}` sends a visitor when that language's pages are not
 * shown. One on the list opens with its first published article, so its
 * redirect is never kept; one that is not offered moved for good.
 */
import { describe, expect, it } from 'vitest'
import { Route } from '../_portal/hc/$locale'

function open(locale: string) {
  const { beforeLoad } = (Route as unknown as { options: { beforeLoad: (ctx: unknown) => void } })
    .options
  try {
    beforeLoad({
      params: { locale },
      location: { href: `/hc/${locale}/articles/x`, searchStr: '' },
      context: {
        settings: {
          helpCenterConfig: {
            locales: { default: 'en', additional: ['fr', 'de'], open: ['de'], chrome: {} },
          },
        },
      },
    })
    return null
  } catch (redirect) {
    const { href, statusCode, headers } = (
      redirect as {
        options: { href: string; statusCode: number; headers: Record<string, string> }
      }
    ).options
    return { href, statusCode, cache: new Headers(headers).get('cache-control') }
  }
}

describe('a help center language whose pages are not shown', () => {
  it('shows one that is open', () => {
    expect(open('de')).toBeNull()
  })

  it.each([
    ['one on the list that is not open yet', 'fr', 302, 'no-store'],
    ['one that is not offered', 'es', 301, 'public, max-age=300'],
  ])('redirects %s', (_name, locale, statusCode, cache) => {
    expect(open(locale)).toEqual({ href: '/hc/en/articles/x', statusCode, cache })
  })
})
