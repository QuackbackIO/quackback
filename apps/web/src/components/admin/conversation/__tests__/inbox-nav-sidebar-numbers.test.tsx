// @vitest-environment happy-dom
/**
 * The inbox nav's counts read in the page's language: digits grouped the way
 * that language groups them ("1.262" in German, "1 262" in French), on the
 * scope rows and on the tag rows alike.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InboxNavItem } from '@/lib/client/conversation/inbox-scope'

afterEach(cleanup)

vi.mock('@/components/shared/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
vi.mock('@tanstack/react-router', () => ({
  useRouteContext: (opts: { select?: (context: Record<string, unknown>) => unknown }) => {
    const context = {
      session: {},
      settings: { featureFlags: { supportInbox: true, supportTickets: true } },
    }
    return opts.select ? opts.select(context) : context
  },
}))

const pending = () => new Promise<never>(() => {})
vi.mock('@/lib/server/functions/conversation-tags', () => ({
  fetchConversationTagsWithCountsFn: async () => [
    { id: 'conversation_tag_1', name: 'Billing', color: '#f00', count: 2048 },
  ],
}))
vi.mock('@/lib/server/functions/conversation-segments', () => ({
  fetchInboxSegmentsWithCountsFn: async () => [],
}))
vi.mock('@/lib/server/functions/conversation-views', () => ({
  listConversationViewsFn: async () => [],
  pinConversationViewFn: vi.fn(),
  unpinConversationViewFn: vi.fn(),
  deleteConversationViewFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/inbox', () => ({
  fetchInboxCountsFn: async () => ({
    mine: 3456,
    unassigned: 1262,
    ticketsByType: { customer: 0, back_office: 0, tracker: 0 },
    test: 0,
  }),
  listInboxItemsFn: pending,
  getConversationTicketLinkFn: pending,
}))
vi.mock('@/lib/server/functions/teams', () => ({ listTeamsFn: async () => [] }))

const { InboxNavSidebar } = await import('../inbox-nav-sidebar')

const NAV: InboxNavItem = { kind: 'view', view: 'all' }

function renderIn(locale: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <IntlProvider locale={locale} defaultLocale="en" messages={{}} onError={() => {}}>
      <QueryClientProvider client={client}>
        <InboxNavSidebar nav={NAV} onSelect={vi.fn()} />
      </QueryClientProvider>
    </IntlProvider>
  )
}

/** As the language writes it; Testing Library reads the narrow no-break space French groups with as a space. */
const inLocale = (locale: string, value: number) =>
  new Intl.NumberFormat(locale).format(value).replace(/\s/g, ' ')

describe('InboxNavSidebar counts', () => {
  for (const locale of ['de', 'fr', 'en']) {
    it(`groups the scope and tag counts as ${locale} does`, async () => {
      renderIn(locale)
      expect(await screen.findByText(inLocale(locale, 1262))).toBeTruthy()
      expect(screen.getByText(inLocale(locale, 3456))).toBeTruthy()
      expect(await screen.findByText(inLocale(locale, 2048))).toBeTruthy()
    })
  }

  it('shows no count without grouping in German', async () => {
    renderIn('de')
    await screen.findByText('1.262')
    expect(screen.queryByText('1262')).toBeNull()
    expect(screen.queryByText('2048')).toBeNull()
  })
})
