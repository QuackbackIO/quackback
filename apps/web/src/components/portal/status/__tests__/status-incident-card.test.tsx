// @vitest-environment happy-dom
/**
 * The active-incident card's excerpt of the latest update ran its lines
 * together: update bodies are plain text typed into a textarea, and the
 * excerpt collapsed their line breaks. It keeps them now, inside the same
 * two-line clamp.
 */
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { StatusIncidentId } from '@quackback/ids'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}))

const { StatusIncidentCard } = await import('../status-incident-card')

afterEach(cleanup)

function renderCard() {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusIncidentCard
        incident={{
          id: 'status_incident_1' as StatusIncidentId,
          title: 'API errors',
          status: 'identified',
          impact: 'major',
          affectedComponents: [],
          updates: [
            { id: 'u1', body: 'Older update', createdAt: '2026-10-10T10:00:00.000Z' },
            {
              id: 'u2',
              body: 'We found the cause.\nA fix is rolling out.',
              createdAt: '2026-10-10T11:00:00.000Z',
            },
          ],
        }}
      />
    </IntlProvider>
  )
}

it("keeps the latest update's line breaks, within the two-line clamp", () => {
  renderCard()
  const excerpt = screen.getByText(
    (_, el) => el?.tagName === 'P' && /found the cause/.test(el.textContent ?? '')
  )
  expect(excerpt.textContent).toBe('We found the cause.\nA fix is rolling out.')
  expect(excerpt).toHaveClass('whitespace-pre-line', 'line-clamp-2')
  expect(screen.queryByText('Older update')).toBeNull()
})

it('says when a monitor incident was posted and detected, the next update, and links on', () => {
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusIncidentCard
        incident={{
          id: 'status_incident_2' as StatusIncidentId,
          kind: 'incident',
          title: 'Checkout API is unavailable',
          status: 'investigating',
          impact: 'critical',
          startedAt: '2026-12-01T09:41:00.000Z',
          postedAt: '2026-12-01T09:51:00.000Z',
          nextUpdateAt: '2026-12-01T10:20:00.000Z',
          affectedComponents: [],
          updates: [],
        }}
      />
    </IntlProvider>
  )
  expect(
    screen.getByText('Posted 09:51 UTC · started 09:41 UTC · Next update by 10:20 UTC')
  ).toBeInTheDocument()
  expect(screen.getByText('View incident')).toBeInTheDocument()
})

it('says only when it was posted when it started then', () => {
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusIncidentCard
        incident={{
          id: 'status_incident_3' as StatusIncidentId,
          kind: 'incident',
          title: 'Search is slow',
          status: 'identified',
          impact: 'minor',
          startedAt: '2026-12-01T09:51:00.000Z',
          postedAt: '2026-12-01T09:51:20.000Z',
          nextUpdateAt: null,
          affectedComponents: [],
          updates: [],
        }}
      />
    </IntlProvider>
  )
  expect(screen.getByText('Posted 09:51 UTC')).toBeInTheDocument()
  expect(screen.queryByText(/Next update/)).toBeNull()
})
