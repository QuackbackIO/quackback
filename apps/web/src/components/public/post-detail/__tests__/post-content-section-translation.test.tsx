// @vitest-environment happy-dom
/**
 * The post's words are translated on the portal's post page only: the admin's
 * roadmap modal, which shows the same section, keeps the author's words even
 * when the workspace translates posts for visitors.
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
      langProps: {},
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

const post = {
  id: 'post_1',
  title: 'Dunkelmodus',
  content: 'Bitte.',
  contentJson: null,
  createdAt: new Date('2026-12-01T00:00:00Z').toISOString(),
  authorName: 'Ada',
  moderationState: 'published',
} as unknown as Parameters<typeof PostContentSection>[0]['post']

function mount(translate?: boolean) {
  return render(
    <IntlProvider locale="fr">
      <PostContentSection post={post} translate={translate} />
    </IntlProvider>
  )
}

afterEach(() => {
  cleanup()
  translatedPost.mockClear()
})

describe('post content section translation', () => {
  it('translates on the portal post page', () => {
    mount(true)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Mode sombre')
    expect(translatedPost).toHaveBeenCalledWith('portal', true)
  })

  it('keeps the author words where the page does not ask, as the admin roadmap modal', () => {
    mount()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Dunkelmodus')
    expect(translatedPost).not.toHaveBeenCalledWith('portal', true)
  })
})
