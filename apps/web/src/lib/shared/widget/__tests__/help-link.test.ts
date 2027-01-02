import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { widgetHelpLinkTarget } from '../help-link'

const BASE = 'https://app.example.com/widget?locale=en'
const ORIGINS = ['https://help.example.com', 'https://app.example.com']

describe('widgetHelpLinkTarget', () => {
  it('reads an article link, relative or on a help center origin', () => {
    const article = { kind: 'article', urlId: 12, slug: 'router-setup' }
    expect(widgetHelpLinkTarget('/hc/en/articles/12-router-setup', BASE, ORIGINS)).toEqual(article)
    expect(
      widgetHelpLinkTarget('https://help.example.com/hc/de/articles/12-router-setup', BASE, ORIGINS)
    ).toEqual(article)
    expect(
      widgetHelpLinkTarget('https://app.example.com/hc/en/articles/12-router-setup/', BASE, [])
    ).toEqual(article)
  })

  it('reads links in every supported language, including regional and three-letter codes', () => {
    for (const locale of SUPPORTED_LOCALES) {
      expect(widgetHelpLinkTarget(`/hc/${locale}/articles/12-router-setup`, BASE, ORIGINS)).toEqual(
        {
          kind: 'article',
          urlId: 12,
          slug: 'router-setup',
        }
      )
    }
    expect(widgetHelpLinkTarget('/hc/pt-BR/collections/3-billing', BASE, ORIGINS)).toMatchObject({
      kind: 'collection',
      urlId: 3,
    })
  })

  it('reads a collection link, with or without its slug', () => {
    expect(widgetHelpLinkTarget('/hc/en/collections/3-billing', BASE, ORIGINS)).toEqual({
      kind: 'collection',
      urlId: 3,
      slug: 'billing',
    })
    expect(widgetHelpLinkTarget('/hc/en/collections/3', BASE, ORIGINS)).toEqual({
      kind: 'collection',
      urlId: 3,
      slug: '',
    })
  })

  it('ignores the query and the fragment', () => {
    expect(
      widgetHelpLinkTarget('/hc/en/articles/12-router-setup?ref=x#step-2', BASE, ORIGINS)
    ).toMatchObject({ kind: 'article', urlId: 12 })
  })

  it('leaves links on other hosts to the browser', () => {
    expect(
      widgetHelpLinkTarget(
        'https://other.example.org/hc/en/articles/12-router-setup',
        BASE,
        ORIGINS
      )
    ).toBeNull()
    expect(widgetHelpLinkTarget('http://help.example.com/hc/en/articles/12-x', BASE, ORIGINS)).toBe(
      null
    )
  })

  it('leaves other paths and malformed links to the browser', () => {
    for (const href of [
      '/hc',
      '/hc/en',
      '/hc/en/articles/12-router-setup/comments',
      '/hc/articles/getting-started/router-setup',
      '/hc/categories/billing',
      '/hc/zz/articles/12-router-setup',
      '/hc/en/articles/router-setup',
      '/hc/en/articles/12',
      '/hc/en/articles/%E0%A4%A',
      '/roadmap',
      'mailto:help@example.com',
      'javascript:alert(1)',
      'http://[',
    ]) {
      expect(widgetHelpLinkTarget(href, BASE, ORIGINS), href).toBeNull()
    }
  })
})
