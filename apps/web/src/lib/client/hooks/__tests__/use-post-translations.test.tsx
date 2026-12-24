// @vitest-environment happy-dom
/**
 * The browser half of post translation: titles on screen together go in one
 * request, an answer for another language is dropped, nothing is asked while
 * switched off, and "Show original" is one remembered choice.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const server = vi.hoisted(() => ({
  titles: vi.fn(),
  body: vi.fn(),
  widgetTitles: vi.fn(),
  widgetBody: vi.fn(),
}))
vi.mock('@/lib/server/functions/post-translations', () => ({
  requestPostTranslationsFn: server.titles,
  requestPostBodyTranslationFn: server.body,
  widgetRequestPostTranslationsFn: server.widgetTitles,
  widgetRequestPostBodyTranslationFn: server.widgetBody,
}))

const { resetShowOriginalPostsForTests, setShowOriginalPosts, useListedPostTitle } =
  await import('../use-post-translations')
const { useTranslatedPost } = await import('../use-translated-post')

function Title({ id, title, on = true }: { id: string; title: string; on?: boolean }) {
  const shown = useListedPostTitle('portal', id, title, on)
  return <li data-translated={shown.translated}>{shown.title}</li>
}

function Page({
  surface = 'portal' as const,
  title = 'Dunkelmodus',
}: {
  surface?: 'portal' | 'widget'
  title?: string
}) {
  const reading = useTranslatedPost(surface, { id: 'post_9', title, content: 'Bitte.' }, true)
  return (
    <div>
      <h1 {...reading.langProps}>{reading.title}</h1>
      <span>{reading.line.result?.status ?? 'none'}</span>
      {reading.line.offerTranslation && (
        <button type="button" onClick={reading.line.onShowTranslation}>
          Show translation
        </button>
      )}
    </div>
  )
}

function renderIn(locale: string, children: React.ReactNode) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale}>{children}</IntlProvider>
    </QueryClientProvider>
  )
}

const translated = (postId: string, title: string) => ({
  postId,
  status: 'translated',
  title,
  contentJson: null,
  sourceLanguage: 'de',
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  setShowOriginalPosts(false)
  window.localStorage.clear()
})

describe('titles in a list', () => {
  it('asks for every title on screen in one request and shows the answers', async () => {
    server.titles.mockResolvedValue({
      locale: 'fr',
      results: [translated('post_1', 'Mode sombre'), translated('post_2', 'Export CSV')],
    })
    renderIn(
      'fr',
      <ul>
        <Title id="post_1" title="Dunkelmodus" />
        <Title id="post_2" title="CSV-Export" />
      </ul>
    )
    expect(await screen.findByText('Mode sombre')).toBeTruthy()
    expect(screen.getByText('Export CSV')).toBeTruthy()
    expect(server.titles).toHaveBeenCalledTimes(1)
    expect(server.titles).toHaveBeenCalledWith({ data: { postIds: ['post_1', 'post_2'] } })
  })

  it('drops an answer made for another language', async () => {
    server.titles.mockResolvedValue({ locale: 'de', results: [translated('post_3', 'Mode')] })
    renderIn('fr', <Title id="post_3" title="Dunkelmodus" />)
    await waitFor(() => expect(server.titles).toHaveBeenCalled())
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(screen.getByText('Dunkelmodus')).toBeTruthy()
  })

  it('asks nothing while switched off', async () => {
    renderIn('fr', <Title id="post_4" title="Dunkelmodus" on={false} />)
    await act(() => new Promise((r) => setTimeout(r, 60)))
    expect(server.titles).not.toHaveBeenCalled()
  })

  it('shows originals once chosen, and remembers the choice in this browser', async () => {
    server.titles.mockResolvedValue({ locale: 'fr', results: [translated('post_5', 'Mode')] })
    renderIn('fr', <Title id="post_5" title="Dunkelmodus" />)
    expect(await screen.findByText('Mode')).toBeTruthy()
    act(() => setShowOriginalPosts(true))
    expect(screen.getByText('Dunkelmodus')).toBeTruthy()
    expect(window.localStorage.getItem('quackback:posts:show-original')).toBe('1')
  })
})

describe('a post page', () => {
  it('shows the translated title marked with the reader language', async () => {
    server.body.mockResolvedValue({ locale: 'fr', results: [translated('post_9', 'Mode sombre')] })
    renderIn('fr', <Page />)
    const heading = await screen.findByRole('heading', { name: 'Mode sombre' })
    expect(heading.getAttribute('lang')).toBe('fr')
    expect(server.body).toHaveBeenCalledWith({ data: { postId: 'post_9' } })
  })

  it('in the widget, sends the widget language with the request', async () => {
    server.widgetBody.mockResolvedValue({
      locale: 'de',
      results: [{ postId: 'post_9', status: 'same_language' }],
    })
    renderIn('de', <Page surface="widget" />)
    expect(await screen.findByText('same_language')).toBeTruthy()
    expect(server.widgetBody).toHaveBeenCalledWith({ data: { postId: 'post_9', locale: 'de' } })
    expect(screen.getByRole('heading', { name: 'Dunkelmodus' }).getAttribute('lang')).toBeNull()
  })

  it('asks again once the post is edited on the page, instead of keeping the old words', async () => {
    server.body
      .mockResolvedValueOnce({ locale: 'fr', results: [translated('post_9', 'Mode sombre')] })
      .mockResolvedValueOnce({ locale: 'fr', results: [translated('post_9', 'Thème sombre')] })
    const client = new QueryClient()
    const tree = (title: string) => (
      <QueryClientProvider client={client}>
        <IntlProvider locale="fr">
          <Page title={title} />
        </IntlProvider>
      </QueryClientProvider>
    )
    const view = render(tree('Dunkelmodus'))
    expect(await screen.findByRole('heading', { name: 'Mode sombre' })).toBeTruthy()
    view.rerender(tree('Dunkles Design'))
    expect(await screen.findByRole('heading', { name: 'Thème sombre' })).toBeTruthy()
    expect(server.body).toHaveBeenCalledTimes(2)
  })
})

describe('a reader who chose originals', () => {
  it('asks nothing on load, for a list or a post page, until they switch to translations', async () => {
    window.localStorage.setItem('quackback:posts:show-original', '1')
    resetShowOriginalPostsForTests()
    server.titles.mockResolvedValue({ locale: 'fr', results: [translated('post_6', 'Export CSV')] })
    server.body.mockResolvedValue({ locale: 'fr', results: [translated('post_9', 'Mode sombre')] })
    renderIn(
      'fr',
      <>
        <ul>
          <Title id="post_6" title="CSV-Export" />
        </ul>
        <Page />
      </>
    )
    await act(() => new Promise((r) => setTimeout(r, 60)))
    expect(server.titles).not.toHaveBeenCalled()
    expect(server.body).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Dunkelmodus' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show translation' }))
    expect(await screen.findByRole('heading', { name: 'Mode sombre' })).toBeTruthy()
    expect(await screen.findByText('Export CSV')).toBeTruthy()
    expect(server.body).toHaveBeenCalledTimes(1)
    expect(server.titles).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem('quackback:posts:show-original')).toBeNull()
  })
})
