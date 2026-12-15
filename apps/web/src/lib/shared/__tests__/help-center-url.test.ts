import { describe, it, expect } from 'vitest'
import {
  localizedHcPath,
  parseHcLocalePath,
  resolveHcLandingLocale,
  closestOfferedLocale,
  formatHcIdSlug,
  parseHcIdSlug,
  hcPathLocale,
  hcArticlePath,
  hcCollectionPath,
  hcLocationHref,
  openHelpCenterLocales,
} from '../help-center-url'

describe('formatHcIdSlug / parseHcIdSlug', () => {
  it('joins a numeric id with the slug', () => {
    expect(formatHcIdSlug(42, 'what-is-quackback')).toBe('42-what-is-quackback')
  })

  it('omits the hyphen when the slug is empty', () => {
    expect(formatHcIdSlug(42, '')).toBe('42')
    expect(formatHcIdSlug(42, '---')).toBe('42')
  })

  it('round-trips a numeric article param', () => {
    const param = formatHcIdSlug(42, 'what-is-quackback')
    expect(parseHcIdSlug(param)).toEqual({
      urlId: 42,
      slug: 'what-is-quackback',
    })
  })

  it('parses an id with no slug', () => {
    expect(parseHcIdSlug('42')).toEqual({ urlId: 42, slug: '' })
  })

  it('rejects a legacy category slug that is not numeric', () => {
    expect(parseHcIdSlug('getting-started')).toBeNull()
  })

  it('rejects a leading-zero or ULID key so legacy slugs stay distinct', () => {
    expect(parseHcIdSlug('01m1cxgr9qf22rxt2vwk5jrchg-what-is-quackback')).toBeNull()
    expect(parseHcIdSlug('0-slug')).toBeNull()
  })
})

describe('hcArticlePath / hcCollectionPath', () => {
  it('always includes the locale, including the default', () => {
    expect(hcArticlePath({ locale: 'en', urlId: 42, slug: 'what-is-quackback' })).toBe(
      '/hc/en/articles/42-what-is-quackback'
    )
    expect(hcCollectionPath({ locale: 'en', urlId: 7, slug: 'getting-started' })).toBe(
      '/hc/en/collections/7-getting-started'
    )
  })

  it('prefixes additional locales the same way', () => {
    expect(hcArticlePath({ locale: 'de', urlId: 42, slug: 'intro' })).toBe(
      '/hc/de/articles/42-intro'
    )
  })
})

describe('localizedHcPath', () => {
  it('leaves the default-locale homepage unprefixed', () => {
    expect(localizedHcPath('en', '/hc')).toBe('/hc')
  })

  it('prefixes content paths even for the default locale', () => {
    expect(localizedHcPath('en', '/hc/collections/billing')).toBe('/hc/en/collections/billing')
  })

  it('prefixes an additional locale', () => {
    expect(localizedHcPath('de', '/hc/collections/billing')).toBe('/hc/de/collections/billing')
  })

  it('prefixes the bare homepage path for additional locales', () => {
    expect(localizedHcPath('de', '/hc')).toBe('/hc/de')
  })

  it('prefixes an article path', () => {
    expect(localizedHcPath('fr', '/hc/articles/id-slug')).toBe('/hc/fr/articles/id-slug')
  })

  it('uses an explicit non-English defaultLocale to keep its homepage unprefixed', () => {
    expect(localizedHcPath('th', '/hc', 'th')).toBe('/hc')
    expect(localizedHcPath('en', '/hc', 'th')).toBe('/hc/en')
    expect(localizedHcPath('th', '/hc/collections/guides', 'th')).toBe('/hc/th/collections/guides')
  })
})

describe('parseHcLocalePath', () => {
  const enabledLocales = ['de', 'fr']

  it('treats an unprefixed path as the default locale', () => {
    expect(parseHcLocalePath('/hc/categories/billing', enabledLocales)).toEqual({
      locale: 'en',
      canonicalPath: '/hc/categories/billing',
    })
  })

  it('recovers the locale and canonical path from a prefixed URL', () => {
    expect(parseHcLocalePath('/hc/de/categories/billing', enabledLocales)).toEqual({
      locale: 'de',
      canonicalPath: '/hc/categories/billing',
    })
  })

  it('recovers the bare locale homepage', () => {
    expect(parseHcLocalePath('/hc/de', enabledLocales)).toEqual({
      locale: 'de',
      canonicalPath: '/hc',
    })
  })

  it('does not mistake the static "categories"/"articles" segments for a locale, since callers only ever pass real SupportedLocale codes as enabledLocales', () => {
    expect(parseHcLocalePath('/hc/categories/billing', enabledLocales)).toEqual({
      locale: 'en',
      canonicalPath: '/hc/categories/billing',
    })
    expect(parseHcLocalePath('/hc/articles/billing/invoices', enabledLocales)).toEqual({
      locale: 'en',
      canonicalPath: '/hc/articles/billing/invoices',
    })
  })

  it('falls back to default locale when the first segment is not enabled', () => {
    expect(parseHcLocalePath('/hc/zz/categories/billing', enabledLocales)).toEqual({
      locale: 'en',
      canonicalPath: '/hc/zz/categories/billing',
    })
  })

  it('honors an explicit non-English defaultLocale on bare /hc and unprefixed paths', () => {
    expect(parseHcLocalePath('/hc', ['th', 'en'], 'th')).toEqual({
      locale: 'th',
      canonicalPath: '/hc',
    })
    expect(parseHcLocalePath('/hc/categories/billing', ['th'], 'th')).toEqual({
      locale: 'th',
      canonicalPath: '/hc/categories/billing',
    })
  })
})

describe('openHelpCenterLocales', () => {
  it('is every extra language until a new one starts to wait', () => {
    expect(openHelpCenterLocales({ additional: ['de', 'fr'] })).toEqual(['de', 'fr'])
    expect(openHelpCenterLocales(undefined)).toEqual([])
  })

  it('is the open ones after that, in the order they were added', () => {
    expect(openHelpCenterLocales({ additional: ['de', 'fr', 'es'], open: ['es', 'de'] })).toEqual([
      'de',
      'es',
    ])
    expect(openHelpCenterLocales({ additional: ['de'], open: [] })).toEqual([])
  })

  it('leaves out a language that was removed', () => {
    expect(openHelpCenterLocales({ additional: ['fr'], open: ['de', 'fr'] })).toEqual(['fr'])
  })
})

describe('closestOfferedLocale', () => {
  it('returns the language itself when it is offered', () => {
    expect(closestOfferedLocale('pt-pt', ['pt-br', 'pt-pt'])).toBe('pt-pt')
  })

  it('returns another regional form of the same language', () => {
    expect(closestOfferedLocale('pt-pt', ['de', 'pt-br'])).toBe('pt-br')
    expect(closestOfferedLocale('pt-br', ['pt-pt'])).toBe('pt-pt')
  })

  it('never crosses between Chinese scripts', () => {
    expect(closestOfferedLocale('zh-tw', ['zh-cn'])).toBeNull()
    expect(closestOfferedLocale('zh-cn', ['zh-tw'])).toBeNull()
  })

  it('returns null for an unrelated language', () => {
    expect(closestOfferedLocale('fr', ['de', 'pt-br'])).toBeNull()
  })
})

describe('resolveHcLandingLocale', () => {
  const base = { enabledAdditionalLocales: ['de', 'fr'], defaultLocale: 'en' }

  it('never redirects when no additional locale is enabled', () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: 'de',
        acceptLanguage: 'de',
        enabledAdditionalLocales: [],
        defaultLocale: 'en',
      })
    ).toBeNull()
  })

  it('a manual cookie choice wins over Accept-Language', () => {
    expect(resolveHcLandingLocale({ ...base, cookieLocale: 'fr', acceptLanguage: 'de' })).toBe('fr')
  })

  it('an explicit cookie choice of the default locale is honored (no redirect)', () => {
    expect(resolveHcLandingLocale({ ...base, cookieLocale: 'en', acceptLanguage: 'de' })).toBeNull()
  })

  it('ignores a stale cookie referencing a since-disabled locale', () => {
    expect(
      resolveHcLandingLocale({ ...base, cookieLocale: 'zh-cn', acceptLanguage: null })
    ).toBeNull()
  })

  it('falls back to Accept-Language detection with no cookie', () => {
    expect(
      resolveHcLandingLocale({ ...base, cookieLocale: null, acceptLanguage: 'de-DE,de;q=0.9' })
    ).toBe('de')
  })

  it('opens the Brazilian Portuguese home for a European Portuguese browser', () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: null,
        acceptLanguage: 'pt-PT,pt;q=0.9,en;q=0.8',
        enabledAdditionalLocales: ['pt-br', 'nb'],
        defaultLocale: 'en',
      })
    ).toBe('pt-br')
  })

  it('opens the European Portuguese home when the help center offers it', () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: null,
        acceptLanguage: 'pt-PT,pt;q=0.9',
        enabledAdditionalLocales: ['pt-br', 'pt-pt'],
        defaultLocale: 'en',
      })
    ).toBe('pt-pt')
  })

  it("opens a sibling of a signed-in person's chosen language", () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: null,
        chosenLocale: 'pt-pt',
        acceptLanguage: null,
        enabledAdditionalLocales: ['pt-br'],
        defaultLocale: 'en',
      })
    ).toBe('pt-br')
  })

  it('keeps a cookie for a language no longer offered on the default home', () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: 'pt-pt',
        acceptLanguage: null,
        enabledAdditionalLocales: ['pt-br'],
        defaultLocale: 'en',
      })
    ).toBeNull()
  })

  it('keeps a browser in the main language home when a sibling is an extra language', () => {
    expect(
      resolveHcLandingLocale({
        cookieLocale: null,
        acceptLanguage: 'pt-BR',
        enabledAdditionalLocales: ['pt-pt'],
        defaultLocale: 'pt-br',
      })
    ).toBeNull()
  })

  it('stays on default when Accept-Language does not match an enabled locale', () => {
    expect(resolveHcLandingLocale({ ...base, cookieLocale: null, acceptLanguage: 'ja' })).toBeNull()
  })

  it('stays on default when Accept-Language resolves to the default locale itself', () => {
    expect(
      resolveHcLandingLocale({ ...base, cookieLocale: null, acceptLanguage: 'en-US' })
    ).toBeNull()
  })

  it("a signed-in person's own language opens its home before the browser language", () => {
    expect(
      resolveHcLandingLocale({
        ...base,
        cookieLocale: null,
        chosenLocale: 'de',
        acceptLanguage: 'fr-FR,fr;q=0.9',
      })
    ).toBe('de')
  })

  it('a person who chose the main language stays on its home whatever the browser says', () => {
    expect(
      resolveHcLandingLocale({
        ...base,
        cookieLocale: null,
        chosenLocale: 'en',
        acceptLanguage: 'fr',
      })
    ).toBeNull()
  })

  it('a person whose language the help center does not offer is not sent on by the browser', () => {
    expect(
      resolveHcLandingLocale({
        ...base,
        cookieLocale: null,
        chosenLocale: 'uk',
        acceptLanguage: 'fr',
      })
    ).toBeNull()
  })

  it("a switcher choice still wins over the person's own language", () => {
    expect(
      resolveHcLandingLocale({
        ...base,
        cookieLocale: 'fr',
        chosenLocale: 'de',
        acceptLanguage: null,
      })
    ).toBe('fr')
  })
})

describe('hcPathLocale', () => {
  it('reads the language a help center address names', () => {
    expect(hcPathLocale('/hc/fr')).toBe('fr')
    expect(hcPathLocale('/hc/fr/articles/12-set-up')).toBe('fr')
    expect(hcPathLocale('/hc/pt-br/collections/3-billing')).toBe('pt-br')
    expect(hcPathLocale('/hc/zh-TW/articles/1')).toBe('zh-tw')
  })

  it('returns null for an address without a supported language', () => {
    expect(hcPathLocale('/hc')).toBeNull()
    expect(hcPathLocale('/hc/categories/getting-started')).toBeNull()
    expect(hcPathLocale('/hc/getting-started')).toBeNull()
    expect(hcPathLocale('/hc/eo/articles/1')).toBeNull()
    expect(hcPathLocale('/roadmap')).toBeNull()
    expect(hcPathLocale('/hcx/fr')).toBeNull()
  })
})

describe('hcLocationHref', () => {
  it('percent-encodes letters outside ASCII and spaces, so the path fits a Location header', () => {
    expect(hcLocationHref('/hc/de/articles/133-使い方')).toBe(
      '/hc/de/articles/133-%E4%BD%BF%E3%81%84%E6%96%B9'
    )
    expect(hcLocationHref('/hc/de/articles/1-rückgabe')).toBe('/hc/de/articles/1-r%C3%BCckgabe')
    expect(hcLocationHref('/hc/de/articles/1-a b')).toBe('/hc/de/articles/1-a%20b')
    expect(() => new Headers({ Location: hcLocationHref('/hc/de/articles/1-你好') })).not.toThrow()
  })

  it('leaves an ASCII path as it is', () => {
    expect(hcLocationHref('/hc/en/articles/1-billing')).toBe('/hc/en/articles/1-billing')
    expect(hcLocationHref('/hc/en/articles/1-100%')).toBe('/hc/en/articles/1-100%')
  })
})
