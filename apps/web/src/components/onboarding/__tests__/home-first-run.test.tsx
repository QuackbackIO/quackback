// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useLayoutEffect, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'
import type { LaunchStatus } from '@/lib/shared/launch-checklist'

const hoisted = vi.hoisted(() => ({
  status: null as unknown,
  progress: {} as Record<string, string>,
  card: vi.fn(),
  dismissWin: vi.fn(),
  dismiss: vi.fn(),
  start: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useWorkspaceSettings: () => ({ name: 'Acme' }),
  useBaseUrl: () => 'https://acme.example.com',
  useSessionContext: () => ({ user: { id: 'user_acme' } }),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
const tourView = vi.hoisted(() => ({ narrow: false }))
vi.mock('@/lib/server/functions/activation', () => ({
  markPublicBoardLinkCopiedFn: vi.fn(),
  markStatusLinkCopiedFn: vi.fn(),
}))
vi.mock('@/lib/client/plg-events', () => ({ recordPlgEvent: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))
vi.mock('@/lib/server/functions/onboarding-progress', () => ({
  getOnboardingProgressFn: async () => ({ ...hoisted.progress }),
  getWinCardFn: hoisted.card,
  dismissWinCardFn: hoisted.dismissWin,
  dismissTourOfferFn: hoisted.dismiss,
}))
vi.mock('sonner', () => ({ toast: { success: hoisted.toast } }))
vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: {
    onboardingStatus: () => ({
      queryKey: ['admin', 'onboarding'],
      queryFn: async () => hoisted.status,
    }),
  },
}))
vi.mock('@/components/admin/settings/boards/create-board-dialog', () => ({
  CreateBoardDialog: () => null,
}))
vi.mock('@/lib/server/functions/admin', () => ({ setLaunchTaskResolutionFn: vi.fn() }))
vi.mock('../product-tour', () => ({ useProductTour: () => ({ start: hoisted.start }) }))

import { HomeGettingStarted, HomeTourOffer } from '../home-launch-plan'
import { markPublicBoardLinkCopiedFn } from '@/lib/server/functions/activation'

const NOW = Date.now()
const OPEN = {
  startsAt: new Date(NOW - 86_400_000).toISOString(),
  endsAt: new Date(NOW + 13 * 86_400_000).toISOString(),
}
const WON = new Date(NOW - 3_600_000).toISOString()
const LEFT_HOME = 'quackback:left-home:user_acme'

/** Support picked at signup; feedback is on by default, so the plan has three tabs. */
function status(overrides: Partial<LaunchStatus> = {}): LaunchStatus {
  return {
    hasBoards: true,
    hasPublicBoard: true,
    memberCount: 1,
    hasBranding: true,
    goals: ['customer_support'],
    launchWindow: OPEN,
    inLaunchWindow: true,
    features: {
      supportInbox: true,
      helpCenter: false,
      statusPage: false,
      integrations: true,
      assistant: false,
    },
    ...overrides,
  }
}

const summary = {
  kind: 'conversation',
  name: 'Ana',
  domain: 'northwind.com',
  subject: 'Where is my invoice?',
  avatarUrl: null,
  at: new Date(NOW).toISOString(),
  href: '/admin/inbox?conversation=conv_1',
}

/** Home's first-run blocks as Home lays them out: the plan area, then the tour offer last. */
function mount({ tour = true }: { tour?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <IntlProvider locale="en" messages={en}>
      <QueryClientProvider client={client}>
        <HomeGettingStarted />
        {tour ? <HomeTourOffer /> : null}
      </QueryClientProvider>
    </IntlProvider>
  )
  return { ...view, client }
}

const plan = () => screen.queryByTestId('launch-plan-card')
const tourOffer = () => screen.queryByText('New here? Take the 60-second tour')

beforeEach(() => {
  localStorage.clear()
  tourView.narrow = false
  window.matchMedia = ((query: string) => ({
    matches: tourView.narrow && query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
  hoisted.progress = {}
  hoisted.card.mockReset()
  hoisted.card.mockResolvedValue(null)
  hoisted.dismissWin.mockReset()
  hoisted.dismissWin.mockResolvedValue({ ok: true })
  hoisted.dismiss.mockReset()
  // The server records Not now on the person, so the next read carries it.
  hoisted.dismiss.mockImplementation(async () => {
    hoisted.progress = { ...hoisted.progress, tourDismissedAt: new Date().toISOString() }
    return { ok: true }
  })
  hoisted.start.mockReset()
  hoisted.toast.mockReset()
})
afterEach(cleanup)

describe('Home first-run cards', () => {
  it('shows an established workspace none of them after an upgrade', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status({ launchWindow: null, inLaunchWindow: false })
    const { client } = mount()
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    expect(tourOffer()).toBeNull()
    expect(plan()).toBeNull()
    expect(screen.queryByTestId('first-win-card')).toBeNull()
    expect(hoisted.card).not.toHaveBeenCalled()
  })

  it('leads with the tabbed plan, and keeps the tour offer away until the owner leaves Home', async () => {
    hoisted.status = status()
    const { client } = mount()
    expect(await screen.findByTestId('launch-plan-card')).toBeVisible()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Workspace2/3',
      'Support1/4',
      'Feedback1/4',
    ])
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    expect(tourOffer()).toBeNull()
  })

  it('offers the tour once the owner has been elsewhere, and remembers Not now', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status()
    const { client } = mount()
    expect(await screen.findByText('New here? Take the 60-second tour')).toBeVisible()
    expect(plan()).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(hoisted.dismiss).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(tourOffer()).toBeNull())
    expect(hoisted.start).not.toHaveBeenCalled()
    expect(plan()).toBeVisible()

    await client.invalidateQueries({ queryKey: ['onboarding', 'progress'] })
    expect(tourOffer()).toBeNull()
  })

  it('puts the tour offer in the page as its own quiet card, never over the plan', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status()
    mount()
    const offer = await screen.findByRole('region', { name: 'New here? Take the 60-second tour' })
    expect(offer.className).not.toMatch(/\bfixed\b/)
    expect(offer.className).toContain('rounded-panel')
    const take = within(offer).getByRole('button', { name: 'Take tour' })
    expect(take.className).not.toContain('bg-primary')
    expect(take.className).toContain('border')
  })

  it('starts the tour from the offer and hides the offer once it was seen', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status()
    mount()
    const offer = await screen.findByRole('region', { name: 'New here? Take the 60-second tour' })
    fireEvent.click(within(offer).getByRole('button', { name: 'Take tour' }))
    expect(hoisted.start).toHaveBeenCalledTimes(1)
    cleanup()

    hoisted.progress = { tourSeenAt: new Date().toISOString() }
    const { client } = mount()
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    expect(tourOffer()).toBeNull()
  })

  it("celebrates a module's first customer above the plan, which waits on the others", async () => {
    hoisted.status = status({ firstWins: { support: WON } })
    hoisted.card.mockResolvedValue({ module: 'support', summary })
    mount()
    const card = await screen.findByTestId('first-win-card')
    expect(card).toHaveAttribute('data-module', 'support')
    expect(hoisted.card).toHaveBeenCalledWith({ data: { module: 'support' } })
    // The plan stays: feedback still waits on its first customer.
    expect(plan()).toBeVisible()
    expect(card.compareDocumentPosition(plan()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(plan()!).getByRole('tab', { name: /Support/ }).textContent).toBe('Support')
  })

  it('dismisses one win card at a time, the plan staying while a module waits', async () => {
    hoisted.status = status({ firstWins: { support: WON } })
    hoisted.card.mockResolvedValue({ module: 'support', summary: null })
    const { client } = mount()
    const card = await screen.findByTestId('first-win-card')
    fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() =>
      expect(hoisted.dismissWin).toHaveBeenCalledWith({ data: { module: 'support' } })
    )
    // The sidebar dock reads the same markers, so it follows at once.
    expect(
      client.getQueryData<Record<string, string>>(['onboarding', 'progress'])?.supportWinShownAt
    ).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('first-win-card')).toBeNull())
    expect(plan()).toBeVisible()
  })

  it('ends the plan when the last module is won and its card dismissed', async () => {
    hoisted.status = status({ firstWins: { support: WON, feedback: WON } })
    hoisted.progress = { supportWinShownAt: WON }
    hoisted.card.mockResolvedValue({ module: 'feedback', summary: null })
    mount()
    const card = await screen.findByTestId('first-win-card')
    expect(card).toHaveAttribute('data-module', 'feedback')
    expect(plan()).toBeVisible()
    fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByTestId('first-win-card')).toBeNull())
    expect(plan()).toBeNull()
  })

  it('does not ask for a card before any first customer', async () => {
    hoisted.status = status()
    const { client } = mount()
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    expect(hoisted.card).not.toHaveBeenCalled()
  })

  it('stops offering the tour once the plan has ended', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status({ firstWins: { support: WON, feedback: WON } })
    hoisted.progress = { supportWinShownAt: WON, feedbackWinShownAt: WON }
    const { client } = mount()
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    expect(tourOffer()).toBeNull()
    expect(plan()).toBeNull()
  })

  it('offers no tour on a phone, where the sidebar it points at is hidden', async () => {
    localStorage.setItem(LEFT_HOME, '1')
    hoisted.status = status()
    tourView.narrow = true
    const { client } = mount()
    await waitFor(() => expect(client.getQueryData(['onboarding', 'progress'])).toBeDefined())
    await screen.findByTestId('launch-plan-card')
    expect(tourOffer()).toBeNull()
  })
})

describe('Home changing in place', () => {
  // Feedback only, with the team invited and feedback tried as the test
  // customer: the plan opens on the Feedback tab, at sharing the board.
  const feedback = (overrides: Partial<LaunchStatus> = {}) =>
    status({
      goals: ['product_feedback'],
      memberCount: 2,
      tried: {
        feedbackPosted: '2026-12-01T10:00:00.000Z',
        feedbackStatused: '2026-12-01T10:05:00.000Z',
      },
      publicBoardId: 'board_1',
      publicBoardPath: '/?board=feedback',
      features: { ...status().features!, supportInbox: false },
      ...overrides,
    })
  const politeText = () => document.querySelector('[aria-live="polite"]')?.textContent

  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    })
    vi.mocked(markPublicBoardLinkCopiedFn).mockImplementation(async () => {
      hoisted.status = feedback({ publicBoardLinkCopiedAt: new Date().toISOString() })
      return { ok: true } as never
    })
  })

  it('moves focus to the next step and says so when Copy board link completes a step', async () => {
    hoisted.status = feedback()
    mount({ tour: false })
    const copy = await screen.findByRole('button', { name: 'Copy board link' })
    copy.focus()
    fireEvent.click(copy)
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe('A customer posts or votes')
    )
    expect(politeText()).toBe('Share your board link done. Next: A customer posts or votes')
  })

  it('moves focus to the next step when focus landed in the plan before Home was listening', async () => {
    hoisted.status = feedback()
    function FocusCopyFirst() {
      useLayoutEffect(() => {
        screen.getByRole('button', { name: 'Copy board link' }).focus()
      }, [])
      return null
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['admin', 'onboarding'], hoisted.status)
    client.setQueryData(['onboarding', 'progress'], {})
    render(
      <IntlProvider locale="en" messages={en}>
        <QueryClientProvider client={client}>
          <HomeGettingStarted />
          <FocusCopyFirst />
        </QueryClientProvider>
      </IntlProvider>
    )
    const copy = screen.getByRole('button', { name: 'Copy board link' })
    expect(document.activeElement).toBe(copy)
    fireEvent.click(copy)
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe('A customer posts or votes')
    )
  })

  it('moves focus to the win card when it arrives while focus is in the plan', async () => {
    hoisted.status = feedback()
    hoisted.card.mockResolvedValue({ module: 'feedback', summary: null })
    const { client } = mount({ tour: false })
    ;(await screen.findByRole('button', { name: 'Copy board link' })).focus()
    hoisted.status = feedback({ firstWins: { feedback: WON } })
    await client.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
    const win = await screen.findByRole('heading', {
      name: 'Your feedback board has its first post or vote',
    })
    await waitFor(() => expect(document.activeElement).toBe(win))
    expect(politeText()).toBe('Your feedback board has its first post or vote')
  })

  it('refreshes Home’s counts when a first customer arrives, so they need no reload', async () => {
    hoisted.status = feedback()
    const { client } = mount({ tour: false })
    await screen.findByRole('button', { name: 'Copy board link' })
    client.setQueryData(['admin', 'overview'], { metrics: [] })
    expect(client.getQueryState(['admin', 'overview'])?.isInvalidated).toBe(false)
    hoisted.card.mockResolvedValue({ module: 'feedback', summary: null })
    hoisted.status = feedback({ firstWins: { feedback: WON } })
    await client.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
    await screen.findByTestId('first-win-card')
    expect(client.getQueryState(['admin', 'overview'])?.isInvalidated).toBe(true)
  })

  it('leaves focus alone when it was somewhere else on Home', async () => {
    hoisted.status = feedback()
    hoisted.card.mockResolvedValue({ module: 'feedback', summary: null })
    const { client } = mount({ tour: false })
    await screen.findByRole('button', { name: 'Copy board link' })
    const composer = document.createElement('textarea')
    document.body.appendChild(composer)
    composer.focus()
    hoisted.status = feedback({ firstWins: { feedback: WON } })
    await client.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
    await screen.findByTestId('first-win-card')
    expect(document.activeElement).toBe(composer)
    composer.remove()
  })

  it('leaves focus alone when it fell to the page after the person moved on from the plan', async () => {
    hoisted.status = feedback()
    hoisted.card.mockResolvedValue({ module: 'feedback', summary: null })
    const { client } = mount({ tour: false })
    ;(await screen.findByRole('button', { name: 'Copy board link' })).focus()
    const composer = document.createElement('textarea')
    document.body.appendChild(composer)
    composer.focus()
    composer.blur()
    expect(document.activeElement).toBe(document.body)
    hoisted.status = feedback({ firstWins: { feedback: WON } })
    await client.invalidateQueries({ queryKey: ['admin', 'onboarding'] })
    const win = await screen.findByRole('heading', {
      name: 'Your feedback board has its first post or vote',
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(document.activeElement).not.toBe(win)
    expect(document.activeElement).toBe(document.body)
    composer.remove()
  })
})
