// @vitest-environment happy-dom
/** Typing in an article stored with a standalone image enables Save and sends the edit. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Editor } from '@tiptap/react'
import type { ArticleId } from '@quackback/ids'
import { renderInEnglish } from '@/test/english-intl'

const mocks = vi.hoisted(() => ({ getArticleFn: vi.fn(), updateMutate: vi.fn() }))

vi.mock('@/lib/server/functions/help-center', () => ({
  getArticleFn: (...args: unknown[]) => mocks.getArticleFn(...args),
}))
vi.mock('@/lib/server/functions/admin', () => ({ listSegmentsFn: vi.fn(async () => []) }))
vi.mock('@/lib/client/mutations/help-center', () => ({
  useUpdateArticle: () => ({ mutate: mocks.updateMutate, isPending: false, isError: false }),
  usePublishArticle: () => ({ mutate: vi.fn(), isPending: false }),
  useUnpublishArticle: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  useImageUpload: () => ({ upload: vi.fn() }),
}))
vi.mock('../help-center-metadata-sidebar', () => ({
  HelpCenterMetadataSidebar: () => null,
  HelpCenterMetadataSidebarContent: () => null,
}))
vi.mock('@/lib/server/functions/help-center-article-languages', () => ({
  getArticleLanguagesFn: vi.fn(async () => ({
    ownLocale: 'en',
    mainLocale: 'en',
    aiAvailable: false,
    autoTranslate: false,
    languages: [],
  })),
}))
vi.mock('../article-translation-pane', () => ({ ArticleTranslationPane: () => null }))
vi.mock('../article-feedback-reasons-dialog', () => ({ ArticleFeedbackReasonsDialog: () => null }))

import { ArticleModalContent } from '../article-modal'

const ARTICLE_ID = 'article_01h455vb4pex5vsknk084sn02q' as ArticleId
const image = { type: 'image', attrs: { src: 'https://cdn.example.com/a.png' } }

afterEach(cleanup)

it('saves an edit to an article that ends with a standalone image', async () => {
  mocks.getArticleFn.mockResolvedValue({
    id: ARTICLE_ID,
    title: 'Getting started',
    description: null,
    content: 'Intro\n\n![](https://cdn.example.com/a.png)',
    contentJson: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] }, image],
    },
    categoryId: 'kb_category_1',
    segmentIds: [],
    publishedAt: null,
    notHelpfulCount: 0,
    category: { slug: 'basics' },
    slug: 'getting-started',
    author: null,
    locale: 'en',
  })
  const { container } = renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <ArticleModalContent articleId={ARTICLE_ID} onClose={() => {}} />
    </QueryClientProvider>
  )
  const dom = await waitFor(() => {
    const element = container.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
    expect(element).not.toBeNull()
    return element!
  })
  const save = screen.getByRole('button', { name: 'Save changes' })
  expect(save).toHaveProperty('disabled', true)

  act(() => dom.editor.view.dispatch(dom.editor.state.tr.insertText('New ', 1)))
  await waitFor(() => expect(save).toHaveProperty('disabled', false))
  fireEvent.click(save)

  await waitFor(() => expect(mocks.updateMutate).toHaveBeenCalled())
  const sent = JSON.stringify(mocks.updateMutate.mock.calls[0][0].contentJson)
  expect(sent).toContain('New Intro')
  expect(sent).toContain(image.attrs.src)
})
