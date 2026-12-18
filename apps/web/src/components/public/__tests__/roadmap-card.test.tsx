// @vitest-environment happy-dom
/**
 * RoadmapCard — the public roadmap board card.
 *
 * Covers the data contract that matters: the vote count and comment count
 * both render from the post data passed in, next to each other.
 */
import { describe, expect, it, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to: _to,
    params: _params,
    children,
    ...rest
  }: {
    to: string
    params?: Record<string, string>
    children: React.ReactNode
    [key: string]: unknown
  }) => <a {...(rest as React.HTMLAttributes<HTMLAnchorElement>)}>{children}</a>,
}))

const translation = vi.hoisted(() => ({
  on: false,
  title: null as string | null,
  asked: [] as Array<{ surface: string; postId: string; enabled: boolean }>,
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePostTranslationOn: () => translation.on,
}))
vi.mock('@/lib/client/hooks/use-post-translations', () => ({
  useListedPostTitle: (surface: string, postId: string, title: string, enabled: boolean) => {
    translation.asked.push({ surface, postId, enabled })
    return enabled && translation.title
      ? { title: translation.title, translated: true }
      : { title, translated: false }
  },
}))

import { RoadmapCard } from '../roadmap-card'

afterEach(() => {
  cleanup()
  translation.on = false
  translation.title = null
  translation.asked = []
})

describe('RoadmapCard', () => {
  it('renders the vote count and comment count side by side', () => {
    render(
      <RoadmapCard
        id="post_1"
        title="Add dark mode"
        voteCount={42}
        commentCount={7}
        board={{ slug: 'general', name: 'General' }}
      />
    )

    expect(screen.getByText('42')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('omits the comment count indicator when there are no comments', () => {
    render(
      <RoadmapCard
        id="post_2"
        title="Add light mode"
        voteCount={3}
        commentCount={0}
        board={{ slug: 'general', name: 'General' }}
      />
    )

    expect(screen.queryByTestId('roadmap-card-comment-count')).not.toBeInTheDocument()
  })
})

describe('RoadmapCard translation', () => {
  it('shows the title in the reader language, marked with it, when posts are translated', () => {
    translation.on = true
    translation.title = 'Mode sombre'
    render(
      <IntlProvider locale="fr">
        <RoadmapCard
          id="post_3"
          title="Dunkelmodus"
          voteCount={1}
          commentCount={0}
          board={{ slug: 'general', name: 'General' }}
        />
      </IntlProvider>
    )
    expect(screen.getByText('Mode sombre')).toHaveAttribute('lang', 'fr')
    expect(screen.queryByText('Dunkelmodus')).not.toBeInTheDocument()
    expect(translation.asked).toContainEqual({ surface: 'portal', postId: 'post_3', enabled: true })
  })

  it('asks nothing and shows the original when posts are not translated', () => {
    render(
      <RoadmapCard
        id="post_4"
        title="Dunkelmodus"
        voteCount={1}
        commentCount={0}
        board={{ slug: 'general', name: 'General' }}
      />
    )
    expect(screen.getByText('Dunkelmodus')).not.toHaveAttribute('lang')
    expect(translation.asked.every((a) => !a.enabled)).toBe(true)
  })
})
