// @vitest-environment happy-dom
/**
 * A collection whose articles live in subcategories must still be browsable
 * from the widget: its subcategories are listed above its own articles and
 * open in place, like the help center's collection page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const fns = vi.hoisted(() => ({
  listCategories: vi.fn(),
  listArticles: vi.fn(),
}))

vi.mock('@/lib/server/functions/widget/help', () => ({
  widgetListPublicCategoriesFn: fns.listCategories,
  widgetListPublicArticlesForCategoryFn: fns.listArticles,
}))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => ({}),
}))
vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({ sessionVersion: 0 }),
}))

import { WidgetHelpCategory } from '../widget-help-category'

const categories = [
  {
    id: 'kb_category_guides',
    parentId: null,
    name: 'Guides',
    description: null,
    icon: null,
    articleCount: 5,
  },
  {
    id: 'kb_category_web',
    parentId: 'kb_category_guides',
    name: 'Web app',
    description: null,
    icon: null,
    articleCount: 3,
  },
  {
    id: 'kb_category_mobile',
    parentId: 'kb_category_guides',
    name: 'Mobile apps',
    description: null,
    icon: null,
    articleCount: 1,
  },
  {
    id: 'kb_category_deep',
    parentId: 'kb_category_web',
    name: 'Browser settings',
    description: null,
    icon: null,
    articleCount: 1,
  },
  {
    id: 'kb_category_faq',
    parentId: null,
    name: 'FAQ',
    description: null,
    icon: null,
    articleCount: 2,
  },
]

function renderCategory(categoryId: string, categoryName: string) {
  const onCategorySelect = vi.fn()
  const onArticleSelect = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <WidgetHelpCategory
          categoryId={categoryId}
          categoryName={categoryName}
          categoryIcon={null}
          onArticleSelect={onArticleSelect}
          onCategorySelect={onCategorySelect}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
  return { onCategorySelect, onArticleSelect }
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WidgetHelpCategory subcategories', () => {
  it('lists direct subcategories above the articles and opens them', async () => {
    fns.listCategories.mockResolvedValue(categories)
    fns.listArticles.mockResolvedValue([
      { id: 'kb_article_1', slug: 'overview', title: 'Overview', description: null },
    ])
    const { onCategorySelect } = renderCategory('kb_category_guides', 'Guides')

    const web = await screen.findByRole('button', { name: /Web app/ })
    const mobile = screen.getByRole('button', { name: /Mobile apps/ })
    const article = await screen.findByRole('button', { name: /Overview/ })
    // Only direct children, in list order, before the collection's articles.
    expect(screen.queryByRole('button', { name: /Browser settings/ })).toBeNull()
    expect(web.compareDocumentPosition(mobile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mobile.compareDocumentPosition(article) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The header counts the whole collection, not just its own articles.
    expect(screen.getByText('5 articles')).toBeTruthy()

    fireEvent.click(web)
    expect(onCategorySelect).toHaveBeenCalledWith('kb_category_web', 'Web app', null)
  })

  it('does not call a collection empty when only its subcategories have articles', async () => {
    fns.listCategories.mockResolvedValue(categories)
    fns.listArticles.mockResolvedValue([])
    renderCategory('kb_category_guides', 'Guides')

    expect(await screen.findByRole('button', { name: /Web app/ })).toBeTruthy()
    await vi.waitFor(() => expect(fns.listArticles).toHaveBeenCalled())
    expect(screen.queryByText('No articles in this category')).toBeNull()
  })

  it('marks the language of a subcategory name that has no translation', async () => {
    fns.listCategories.mockResolvedValue(
      categories.map((c) => (c.id === 'kb_category_web' ? { ...c, locale: 'ar' } : c))
    )
    fns.listArticles.mockResolvedValue([])
    renderCategory('kb_category_guides', 'Guides')

    const name = await screen.findByText('Web app')
    expect(name.getAttribute('lang')).toBe('ar')
    expect(name.getAttribute('dir')).toBe('rtl')
  })

  it('keeps the empty state for a collection with nothing in it', async () => {
    fns.listCategories.mockResolvedValue(categories)
    fns.listArticles.mockResolvedValue([])
    renderCategory('kb_category_faq', 'FAQ')

    expect(await screen.findByText('No articles in this category')).toBeTruthy()
  })
})
