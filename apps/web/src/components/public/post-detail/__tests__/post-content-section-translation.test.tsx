// @vitest-environment happy-dom
/**
 * The post's words are translated on the portal's post page only
 * (TranslatedPostContentSection): the admin's roadmap modal shows the plain
 * section, which keeps the author's words and asks for no translation.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const translatedPost = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client/hooks/use-translated-post', () => ({
  useTranslatedPost: (surface: string, post: { title: string }, enabled: boolean) => {
    translatedPost(surface, enabled)
    return {
      title: enabled ? 'Mode sombre' : post.title,
      content: '',
      contentJson: null,
      langProps: enabled ? { lang: 'fr', dir: 'ltr' } : {},
      line: { result: undefined },
    }
  },
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({ usePostTranslationOn: () => true }))
vi.mock('../similar-posts-section', () => ({ SimilarPostsSection: () => null }))
vi.mock('../post-actions-menu', () => ({ PostActionsMenu: () => null }))
vi.mock('@/components/public/post-content', () => ({ PostContent: () => null }))
vi.mock('@/components/shared/post-translation-line', () => ({ PostTranslationLine: () => null }))

const { PostContentSection } = await import('../post-content-section')
const { TranslatedPostContentSection } = await import('../translated-post-content-section')

const post = {
  id: 'post_1',
  title: 'Dunkelmodus',
  content: 'Bitte.',
  contentJson: null,
  createdAt: new Date('2026-12-01T00:00:00Z').toISOString(),
  authorName: 'Ada',
  moderationState: 'published',
} as unknown as Parameters<typeof PostContentSection>[0]['post']

afterEach(() => {
  cleanup()
  translatedPost.mockClear()
})

describe('post content section translation', () => {
  it('translates on the portal post page, marked with the reader language', () => {
    render(
      <IntlProvider locale="fr">
        <TranslatedPostContentSection post={post} />
      </IntlProvider>
    )
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Mode sombre')
    expect(heading).toHaveAttribute('lang', 'fr')
    expect(translatedPost).toHaveBeenCalledWith('portal', true)
  })

  it('asks for nothing while the author edits', () => {
    render(
      <IntlProvider locale="fr">
        <TranslatedPostContentSection post={post} isEditing />
      </IntlProvider>
    )
    expect(translatedPost).not.toHaveBeenCalledWith('portal', true)
  })

  it('keeps the author words in the plain section, as the admin roadmap modal shows it', () => {
    render(
      <IntlProvider locale="fr">
        <PostContentSection post={post} />
      </IntlProvider>
    )
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Dunkelmodus')
    expect(heading).not.toHaveAttribute('lang')
    expect(translatedPost).not.toHaveBeenCalled()
  })
})
