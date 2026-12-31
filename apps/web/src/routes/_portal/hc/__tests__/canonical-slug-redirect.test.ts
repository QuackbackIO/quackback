import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isRedirect } from '@tanstack/react-router'

const getPublicArticlePageFn = vi.fn()
const getPublicCollectionPageFn = vi.fn()
vi.mock('@/lib/server/functions/help-center', () => ({
  getPublicArticlePageFn: (...args: unknown[]) => getPublicArticlePageFn(...args),
  getPublicCollectionPageFn: (...args: unknown[]) => getPublicCollectionPageFn(...args),
}))

const { Route: ArticleRoute } = await import('../$locale/articles/$idSlug/index')
const { Route: CollectionRoute } = await import('../$locale/collections/$idSlug')

type LoaderFn = (ctx: { params: { locale: string; idSlug: string } }) => Promise<unknown>

async function thrownBy(loader: unknown, idSlug: string): Promise<Response> {
  try {
    await (loader as LoaderFn)({ params: { locale: 'de', idSlug } })
  } catch (thrown) {
    expect(isRedirect(thrown)).toBe(true)
    return thrown as Response
  }
  throw new Error('expected a redirect')
}

describe('/hc/{locale} canonical slug redirect', () => {
  beforeEach(() => {
    getPublicArticlePageFn.mockReset()
    getPublicCollectionPageFn.mockReset()
  })

  it('sends a stale article link to a slug written in any script', async () => {
    getPublicArticlePageFn.mockResolvedValue({
      canonicalIdSlug: '133-使い方',
      article: { urlId: 133, slug: '使い方' },
    })
    const res = await thrownBy(ArticleRoute.options.loader, '133-old')
    expect(res.headers.get('Location')).toBe('/hc/de/articles/133-%E4%BD%BF%E3%81%84%E6%96%B9')
  })

  it('sends a stale collection link to a slug written in any script', async () => {
    getPublicCollectionPageFn.mockResolvedValue({
      canonicalIdSlug: '91-rückgabe',
      category: { urlId: 91, slug: 'rückgabe' },
    })
    const res = await thrownBy(CollectionRoute.options.loader, '91-old')
    expect(res.headers.get('Location')).toBe('/hc/de/collections/91-r%C3%BCckgabe')
  })
})
