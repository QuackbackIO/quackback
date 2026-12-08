// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'
import type { LaunchStatus } from '@/lib/shared/launch-checklist'

const hoisted = vi.hoisted(() => ({
  fetches: 0,
  progressFetches: 0,
  canView: true,
  role: 'admin',
  status: null as unknown,
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: '/admin' } }),
}))
vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: {
    onboardingStatus: () => ({
      queryKey: ['admin', 'onboarding'],
      queryFn: async () => {
        hoisted.fetches++
        return hoisted.status
      },
      staleTime: 0,
      refetchOnWindowFocus: true,
    }),
  },
}))
vi.mock('@/lib/server/functions/onboarding-progress', () => ({
  getOnboardingProgressFn: async () => {
    hoisted.progressFetches++
    return {}
  },
}))
vi.mock('@/lib/server/functions/admin', () => ({ setLaunchTaskResolutionFn: vi.fn() }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (permission: string) => permission === 'member.view' && hoisted.canView,
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useSessionContext: () => ({ user: { id: 'user_acme' } }),
  useUserRole: () => hoisted.role,
}))

import { LaunchPlanDock, LaunchPlanInHelp } from '../launch-plan-dock'
import { launchStatusQuery, onboardingProgressQuery } from '../use-launch-plan'

const NOW = Date.now()
const window_ = {
  startsAt: new Date(NOW - 86_400_000).toISOString(),
  endsAt: new Date(NOW + 13 * 86_400_000).toISOString(),
}
const open: LaunchStatus = {
  hasBoards: true,
  hasPublicBoard: true,
  memberCount: 1,
  hasBranding: true,
  launchWindow: window_,
  inLaunchWindow: true,
  goals: ['product_feedback', 'customer_support', 'help_center'],
  features: {
    supportInbox: true,
    helpCenter: true,
    statusPage: false,
    integrations: true,
    assistant: false,
  },
}
// Every chore is done: the plan still waits for a customer.
const choresDone: LaunchStatus = {
  ...open,
  publicBoardLinkCopiedAt: '2026-10-03T10:00:00.000Z',
  hasWidgetInstalled: true,
  hasWidgetEnabled: true,
  hasHelpArticle: true,
  hasBranding: true,
  hasPublishedChangelog: true,
  hasIntegration: true,
  memberCount: 2,
  helpCenterLinkCopiedAt: '2026-10-03T10:00:00.000Z',
  tried: {
    feedbackStatused: '2026-10-03T10:00:00.000Z',
    supportReplied: '2026-10-03T10:00:00.000Z',
    agentAnswered: '2026-10-03T10:00:00.000Z',
  },
}
const WON_AT = new Date(NOW - 3_600_000).toISOString()
// Every module tab has its first customer.
const resolved: LaunchStatus = {
  ...choresDone,
  firstWins: { feedback: WON_AT, support: WON_AT, helpCenter: WON_AT },
}
// This person dismissed every module's win card.
const allDismissed = {
  feedbackWinShownAt: WON_AT,
  supportWinShownAt: WON_AT,
  helpCenterWinShownAt: WON_AT,
}
const PROGRESS_KEY = ['onboarding', 'progress']

/** Home's own reads of the launch status and this person's markers. */
function HomeReads() {
  useQuery(launchStatusQuery())
  useQuery(launchStatusQuery({ poll: false }))
  useQuery(onboardingProgressQuery())
  return null
}

function mount(
  cached?: { status?: LaunchStatus; progress?: Record<string, string> },
  children: ReactNode = <LaunchPlanDock />
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (cached?.status) client.setQueryData(['admin', 'onboarding'], cached.status)
  if (cached?.progress) client.setQueryData(PROGRESS_KEY, cached.progress)
  const view = render(
    <IntlProvider locale="en" messages={en}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </IntlProvider>
  )
  return { ...view, client }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

function refocus() {
  act(() => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
}

beforeEach(() => {
  localStorage.clear()
  hoisted.fetches = 0
  hoisted.progressFetches = 0
  hoisted.canView = true
  hoisted.role = 'admin'
  hoisted.status = open
})
afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
})

describe('launch plan dock', () => {
  it('declares a fetcher for the progress markers it reads, so nothing logs a missing queryFn', async () => {
    const { client } = mount({ status: open })
    await screen.findByRole('link', { name: /Launch plan/ })
    const query = client.getQueryCache().find({ queryKey: PROGRESS_KEY })
    expect(query?.options.queryFn).toBeTypeOf('function')
    // Still never fetched by the dock itself.
    expect(hoisted.progressFetches).toBe(0)
    // A refetch that does reach it works instead of erroring.
    await client.fetchQuery({ queryKey: PROGRESS_KEY, staleTime: 0 })
    expect(hoisted.progressFetches).toBe(1)
  })

  it('is a plain link to the Launch plan page counting steps across every tab', async () => {
    mount({ status: open })
    const link = await screen.findByRole('link', { name: /Launch plan/ })
    expect(link).toHaveAttribute('href', '/admin/getting-started')
    // Workspace 2/3, Feedback 1/3, Support 1/3, Help center 1/3.
    expect(link).toHaveTextContent('5 of 15')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('never loads the launch status itself: away from Home it shows the last count it saw', async () => {
    mount({ status: open })
    await screen.findByRole('link', { name: /Launch plan/ })
    cleanup()

    // Another page after a reload: nothing is loaded, and nothing is asked for.
    hoisted.status = choresDone
    mount()
    expect(await screen.findByRole('link', { name: /Launch plan/ })).toHaveTextContent('5 of 15')
    refocus()
    await settle()
    expect(screen.getByRole('link', { name: /Launch plan/ })).toHaveTextContent('5 of 15')
    expect(hoisted.fetches).toBe(0)
    expect(hoisted.progressFetches).toBe(0)
  })

  it('shows nothing on a page that has not loaded the plan and never saw it', async () => {
    mount()
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
    expect(hoisted.fetches).toBe(0)
  })

  it('catches up as Home refetches on focus in the launch window', async () => {
    mount(
      { status: open, progress: {} },
      <>
        <HomeReads />
        <LaunchPlanDock />
      </>
    )
    expect(await screen.findByRole('link', { name: /Launch plan/ })).toHaveTextContent('5 of 15')
    hoisted.status = choresDone
    refocus()
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Launch plan/ })).toHaveTextContent('12 of 15')
    )
  })

  it('leaves Home alone on focus once the launch window has closed', async () => {
    const closed = { ...open, inLaunchWindow: false }
    hoisted.status = closed
    mount({ status: closed, progress: {} }, <HomeReads />)
    await settle()
    hoisted.fetches = 0
    refocus()
    await settle()
    expect(hoisted.fetches).toBe(0)
  })

  it('stays after every module is won, all done, until each win card is dismissed', async () => {
    const { client } = mount({ status: resolved, progress: {} })
    const link = await screen.findByRole('link', { name: /Launch plan/ })
    expect(link).toHaveTextContent('15 of 15')

    // One card dismissed is not enough.
    act(() => client.setQueryData(PROGRESS_KEY, { feedbackWinShownAt: WON_AT }))
    await settle()
    expect(screen.getByRole('link', { name: /Launch plan/ })).toBeTruthy()

    // Dismissing the last win card on Home writes the marker into the cache.
    act(() => client.setQueryData(PROGRESS_KEY, allDismissed))
    await waitFor(() => expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull())
    cleanup()

    // And stays gone after a reload, on a page that loaded the status but not the markers.
    mount({ status: resolved })
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
    expect(hoisted.progressFetches).toBe(0)
  })

  it('stays while one module still waits, however many others are won', async () => {
    const someWon = { ...choresDone, firstWins: { feedback: WON_AT, support: WON_AT } }
    mount({ status: someWon, progress: { feedbackWinShownAt: WON_AT, supportWinShownAt: WON_AT } })
    expect(await screen.findByRole('link', { name: /Launch plan/ })).toHaveTextContent('14 of 15')
  })

  it('draws its track so it shows in a light theme', async () => {
    mount({ status: open })
    const link = await screen.findByRole('link', { name: /Launch plan/ })
    const track = link.querySelector('[aria-hidden="true"]')
    expect(track?.className).toContain('bg-foreground/10')
  })

  it('is absent for a teammate who is not an admin', async () => {
    hoisted.role = 'member'
    mount({ status: open })
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
  })

  it('goes when the window closes on a page without the markers, though it last showed', async () => {
    mount({ status: open })
    await screen.findByRole('link', { name: /Launch plan/ })
    cleanup()
    mount({ status: { ...open, inLaunchWindow: false } })
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
  })

  it('is absent once the launch window has closed', async () => {
    mount({ status: { ...open, inLaunchWindow: false } })
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
  })

  it('is absent for someone who cannot see the team', async () => {
    hoisted.canView = false
    mount({ status: open })
    await settle()
    expect(screen.queryByRole('link', { name: /Launch plan/ })).toBeNull()
  })
})

const helpProbe = (
  <LaunchPlanInHelp>
    <p>offered</p>
  </LaunchPlanInHelp>
)
const offered = () => screen.queryByText('offered') !== null

describe('the Launch plan in Help', () => {
  it('is offered until the plan ends, and skipped steps do not end it', async () => {
    mount({ status: open }, helpProbe)
    expect(await screen.findByText('offered')).toBeTruthy()
    cleanup()

    // Every module won: still offered until each win card is dismissed.
    mount({ status: resolved, progress: {} }, helpProbe)
    expect(await screen.findByText('offered')).toBeTruthy()
    cleanup()

    mount({ status: resolved, progress: allDismissed }, helpProbe)
    await settle()
    expect(offered()).toBe(false)
  })

  it('goes when the launch window closes, won or not, exactly as the dock does', async () => {
    mount({ status: { ...open, inLaunchWindow: false }, progress: {} }, helpProbe)
    await settle()
    expect(offered()).toBe(false)
    cleanup()

    mount({ status: { ...resolved, inLaunchWindow: false }, progress: {} }, helpProbe)
    await settle()
    expect(offered()).toBe(false)
  })

  it('never loads the launch status itself, and remembers the last answer for other pages', async () => {
    mount({ status: open }, helpProbe)
    await screen.findByText('offered')
    cleanup()

    mount(undefined, helpProbe)
    expect(await screen.findByText('offered')).toBeTruthy()
    expect(hoisted.fetches).toBe(0)
  })

  it('never comes for a teammate', async () => {
    hoisted.role = 'member'
    mount({ status: open }, helpProbe)
    await settle()
    expect(offered()).toBe(false)
  })

  it('is not offered to a workspace that never had a launch plan', async () => {
    mount({ status: { ...open, launchWindow: null, inLaunchWindow: false } }, helpProbe)
    await settle()
    expect(offered()).toBe(false)
  })
})
