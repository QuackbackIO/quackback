// @vitest-environment happy-dom
/**
 * Links in a widget article to another article or a collection of the same
 * help center open inside the widget. Other links, and clicks that ask for a
 * new tab, keep the link's own target.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const fns = vi.hoisted(() => ({
  resolveArticle: vi.fn(),
  listCategories: vi.fn(),
}))

vi.mock('@/lib/server/functions/widget/help', () => ({
  widgetResolvePublicArticleRefFn: fns.resolveArticle,
  widgetListPublicCategoriesFn: fns.listCategories,
  widgetListPublicArticlesForCategoryFn: vi.fn(async () => []),
  widgetRecordArticleFeedbackFn: vi.fn(async () => ({ success: true })),
  widgetRecordArticleViewFn: vi.fn(async () => ({ success: true, counted: true })),
}))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => ({}),
  generateOneTimeToken: async () => null,
}))
vi.mock('@/lib/client/widget-bridge', () => ({ sendToHost: vi.fn() }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useSectionLinks: () => ({
    origins: { primary: 'https://app.example.com', help: 'https://help.example.com' },
    hostOrigin: 'https://app.example.com',
  }),
}))
vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({
    isIdentified: false,
    canPortalHandoff: false,
    sessionVersion: 0,
    ensureSession: async () => true,
  }),
}))

import { WidgetHelpDetail } from '../widget-help-detail'

const link = (href: string, text: string) => ({
  type: 'text',
  text,
  marks: [{ type: 'link', attrs: { href } }],
})

fns.resolveArticle.mockImplementation(async () => ({
  id: 'kb_article_1',
  urlId: 1,
  slug: 'router',
  title: 'Router setup',
  locale: 'en',
  resolvedLocale: 'en',
  content: '',
  contentJson: {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          link('/hc/en/articles/12-wifi-setup', 'Wi-Fi setup'),
          link('https://help.example.com/hc/en/collections/3-billing', 'Billing'),
          link('/hc/en/collections/99-gone', 'Gone'),
          link('https://example.org/docs', 'Vendor docs'),
        ],
      },
    ],
  },
  category: { id: 'kb_category_1', name: 'Setup' },
}))
fns.listCategories.mockImplementation(async () => [
  { id: 'kb_category_3', urlId: 3, slug: 'billing', name: 'Billing', icon: null },
])

async function renderArticle() {
  const onArticleLink = vi.fn()
  const onCategorySelect = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" onError={() => {}}>
        <WidgetHelpDetail
          articleRef="router"
          onArticleLink={onArticleLink}
          onCategorySelect={onCategorySelect}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
  await screen.findByText('Wi-Fi setup')
  // The collection list arrives after the article.
  await vi.waitFor(() => expect(fns.listCategories).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { onArticleLink, onCategorySelect }
}

/** Clicks a link and reports whether the browser would follow it (the test never does). */
function click(text: string, init: MouseEventInit = {}) {
  let followed = false
  const listener = (event: Event) => {
    followed = !event.defaultPrevented
    event.preventDefault()
  }
  document.addEventListener('click', listener)
  fireEvent.click(screen.getByText(text), { button: 0, ...init })
  document.removeEventListener('click', listener)
  return followed
}

afterEach(cleanup)

describe('WidgetHelpDetail links', () => {
  it('opens a link to another article in the widget', async () => {
    const { onArticleLink } = await renderArticle()
    expect(click('Wi-Fi setup')).toBe(false)
    expect(onArticleLink).toHaveBeenCalledWith('wifi-setup')
  })

  it('opens a link to a collection the visitor can see in the widget', async () => {
    const { onCategorySelect } = await renderArticle()
    expect(click('Billing')).toBe(false)
    expect(onCategorySelect).toHaveBeenCalledWith('kb_category_3', 'Billing')
  })

  it('leaves external links and unknown collections to the browser', async () => {
    const { onArticleLink, onCategorySelect } = await renderArticle()
    expect(click('Vendor docs')).toBe(true)
    expect(click('Gone')).toBe(true)
    expect(onArticleLink).not.toHaveBeenCalled()
    expect(onCategorySelect).not.toHaveBeenCalled()
  })

  it('keeps a modifier click or a middle click as a new tab', async () => {
    const { onArticleLink } = await renderArticle()
    expect(click('Wi-Fi setup', { ctrlKey: true })).toBe(true)
    expect(click('Wi-Fi setup', { metaKey: true })).toBe(true)
    expect(click('Wi-Fi setup', { button: 1 })).toBe(true)
    expect(onArticleLink).not.toHaveBeenCalled()
  })

  it('keeps the new-tab target on the rendered link', async () => {
    await renderArticle()
    expect(screen.getByText('Wi-Fi setup').closest('a')).toHaveAttribute('target', '_blank')
  })
})
