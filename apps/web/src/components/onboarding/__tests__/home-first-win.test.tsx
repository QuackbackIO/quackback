// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'
import type { FirstWinSummary } from '@/lib/server/domains/onboarding/first-win-summary'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))

import { HomeFirstWin } from '../home-first-win'

afterEach(cleanup)

const idea: FirstWinSummary = {
  kind: 'idea',
  name: 'Ana Silva',
  domain: 'northwind.example',
  subject: 'Export ideas to CSV',
  votes: 1,
  avatarUrl: null,
  at: '2026-10-01T10:00:00.000Z',
  href: '/admin/feedback?post=post_1',
}

function show(summary: FirstWinSummary | null) {
  return render(
    <IntlProvider locale="en" messages={en}>
      <HomeFirstWin summary={summary} pending={false} onDismiss={() => {}} />
    </IntlProvider>
  )
}

describe('the first win', () => {
  it('leads with the outcome, then who it was and their idea in their words', () => {
    show(idea)
    const card = screen.getByRole('region', { name: 'Your first customer post is in' })
    const heading = within(card).getByRole('heading', { name: 'Your first customer post is in' })
    // Focus can land on it when the win arrives while someone is on Home.
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(card).toHaveTextContent('Ana Silva from northwind.example · 1 vote')
    expect(within(card).getByText('AS')).toBeTruthy()
    expect(card.querySelector('blockquote')?.textContent).toBe('Export ideas to CSV')
  })

  it('has View post as its one filled button, and a quiet Dismiss', () => {
    show(idea)
    const card = screen.getByRole('region', { name: 'Your first customer post is in' })
    const view = within(card).getByRole('link', { name: 'View post' })
    expect(view).toHaveAttribute('href', '/admin/feedback?post=post_1')
    expect(view.className).toContain('bg-primary')
    const dismiss = within(card).getByRole('button', { name: 'Dismiss' })
    expect(dismiss.className).not.toContain('bg-primary')
  })

  it('names an anonymous visitor plainly, so a generated name never reads as a person', () => {
    show({ ...idea, name: 'Wild Otter', domain: null, visitor: true, votes: 0 })
    const card = screen.getByRole('region', { name: 'Your first customer post is in' })
    expect(card).toHaveTextContent('Wild Otter (an anonymous visitor)')
    // No initials, which would make the handle look like someone's name.
    expect(within(card).queryByText('WO')).toBeNull()

    cleanup()
    show({ ...idea, name: null, domain: null, visitor: true, votes: 0 })
    expect(screen.getByRole('region')).toHaveTextContent('An anonymous visitor')
  })

  it('keeps what the customer wrote in its own direction, apart from our copy', () => {
    show({ ...idea, name: 'Wild Otter', domain: 'acme.example', visitor: false, votes: 0 })
    const card = screen.getByRole('region')
    expect(within(card).getByText('Wild Otter').closest('[dir="auto"]')).not.toBeNull()
    expect(within(card).getByText('acme.example').closest('[dir="auto"]')).not.toBeNull()
    expect(within(card).getByText('Export ideas to CSV').closest('[dir="auto"]')).not.toBeNull()
    // The sentence around them is ours, in the page's direction.
    expect(within(card).getByText(/from/).closest('[dir="auto"]')).toBeNull()
  })

  it('says what the goal reached, for each kind of first win', () => {
    const titles: Array<[FirstWinSummary['kind'], string]> = [
      ['vote', 'Your first customer vote is in'],
      ['teamIdea', 'Your team’s first post is in'],
      ['conversation', 'Your first customer conversation'],
      ['helpful', 'A customer found your article helpful'],
      ['subscriber', 'Your first subscriber'],
    ]
    for (const [kind, title] of titles) {
      show({ ...idea, kind })
      expect(screen.getByRole('heading', { name: title })).toBeTruthy()
      cleanup()
    }
  })

  it('links a help center win to the article that helped', () => {
    show({
      kind: 'helpful',
      name: null,
      domain: null,
      visitor: true,
      subject: 'How do I reset my password?',
      avatarUrl: null,
      at: '2026-10-01T10:00:00.000Z',
      href: '/admin/help-center?article=article_1',
    })
    expect(screen.getByRole('region')).toHaveTextContent('How do I reset my password?')
    expect(screen.getByRole('link', { name: 'See article' })).toHaveAttribute(
      'href',
      '/admin/help-center?article=article_1'
    )
  })
})
