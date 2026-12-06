// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/locales/en.json'
import type { LaunchStatus } from '@/lib/shared/launch-checklist'

const hoisted = vi.hoisted(() => ({
  status: null as unknown,
  resolutions: [] as unknown[],
  events: [] as unknown[],
  start: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
    ...props
  }: {
    to: string
    search?: Record<string, string>
    children: ReactNode
  }) => (
    <a href={search ? `${to}?${new URLSearchParams(search)}` : to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}))
vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: {
    onboardingStatus: () => ({
      queryKey: ['admin', 'onboarding'],
      queryFn: async () => hoisted.status,
    }),
  },
}))
vi.mock('@/lib/server/functions/admin', () => ({
  setLaunchTaskResolutionFn: async (input: unknown) => {
    hoisted.resolutions.push(input)
    return { taskResolutions: {} }
  },
}))
vi.mock('@/lib/server/functions/activation', () => ({
  markPublicBoardLinkCopiedFn: vi.fn(),
  markStatusLinkCopiedFn: vi.fn(),
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useBaseUrl: () => 'https://acme.example.com',
  useSessionContext: () => ({ user: { id: 'user_acme' } }),
}))
vi.mock('@/lib/client/plg-events', () => ({
  recordPlgEvent: (event: unknown) => hoisted.events.push(event),
}))
vi.mock('@/components/admin/settings/boards/create-board-dialog', () => ({
  CreateBoardDialog: () => null,
}))
vi.mock('../product-tour', () => ({ useProductTour: () => ({ start: hoisted.start }) }))

import { LaunchPlanPage } from '../launch-plan-page'

const AT = '2026-10-03T10:00:00.000Z'
const NOW = Date.now()

const status: LaunchStatus = {
  hasBoards: true,
  hasPublicBoard: true,
  publicBoardId: 'board_1',
  publicBoardPath: '/?board=feedback',
  publicBoardSlug: 'feedback',
  memberCount: 1,
  hasBranding: true,
  goals: ['product_feedback', 'customer_support'],
  useCase: 'product_feedback',
  inLaunchWindow: true,
  launchWindow: {
    startsAt: new Date(NOW - 2 * 86_400_000).toISOString(),
    endsAt: new Date(NOW + 12 * 86_400_000).toISOString(),
  },
  features: {
    supportInbox: true,
    helpCenter: true,
    statusPage: false,
    integrations: true,
    assistant: false,
    changelog: false,
  },
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['admin', 'onboarding'], hoisted.status)
  const view = render(
    <IntlProvider locale="en" messages={en}>
      <QueryClientProvider client={client}>
        <LaunchPlanPage />
      </QueryClientProvider>
    </IntlProvider>
  )
  return { ...view, client }
}

const tab = (name: RegExp) => screen.getByRole('tab', { name })
/** The selected tab's panel. */
const panel = () => {
  const selected = screen
    .getAllByRole('tab')
    .find((t) => t.getAttribute('aria-selected') === 'true')!
  return document.getElementById(selected.getAttribute('aria-controls')!) as HTMLElement
}
const header = (name: string) =>
  within(panel()).getByRole('button', { name: new RegExp(`^${name}`) })
const stepDone = () =>
  hoisted.events.filter((event) => (event as { name: string }).name === 'launch_step_done')

beforeEach(() => {
  localStorage.clear()
  hoisted.status = status
  hoisted.resolutions = []
  hoisted.events = []
  hoisted.start.mockReset()
})
afterEach(cleanup)

describe('Launch plan page', () => {
  it('shows a Workspace tab first, then one tab per module that is on, with counts', () => {
    mount()
    expect(screen.getByRole('heading', { level: 1, name: 'Launch plan' })).toBeVisible()
    const names = screen.getAllByRole('tab').map((t) => t.textContent)
    // Each module tab tries its module as the test customer, or shares it, before its first customer.
    expect(names).toEqual(['Workspace2/3', 'Feedback1/4', 'Support1/4', 'Help center1/4'])
    expect(screen.getByTestId('launch-plan-count')).toHaveTextContent('5 of 15 done · day 3 of 14')
  })

  it('opens on the first tab with a step the owner can do, its next step expanded', () => {
    mount()
    expect(tab(/Workspace/)).toHaveAttribute('aria-selected', 'true')
    expect(header('Invite your team')).toHaveAttribute('aria-expanded', 'true')
    expect(within(panel()).getByRole('button', { name: 'Skip Invite your team' })).toBeTruthy()
  })

  it('opens any step like an accordion, closing the one open before', () => {
    mount()
    fireEvent.click(header('Make it look like your brand'))
    expect(header('Make it look like your brand')).toHaveAttribute('aria-expanded', 'true')
    expect(header('Invite your team')).toHaveAttribute('aria-expanded', 'false')
    // A done step says where to change it.
    expect(within(panel()).getByRole('link', { name: 'Edit in Customise' })).toHaveAttribute(
      'href',
      '/admin/settings/portal/customise'
    )
    fireEvent.click(header('Make it look like your brand'))
    expect(header('Make it look like your brand')).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens the live row with where to see the page and who can see it', () => {
    mount()
    fireEvent.click(tab(/Feedback/))
    fireEvent.click(header('Your board is live'))
    expect(within(panel()).getByRole('link', { name: /View board/ })).toHaveAttribute(
      'href',
      'https://acme.example.com/?board=feedback'
    )
    expect(within(panel()).getByRole('link', { name: 'Who can see it' })).toHaveAttribute(
      'href',
      '/admin/settings/boards/feedback?tab=access'
    )
  })

  it("ends each module tab with its own first customer, which offers that module's share action and no Skip", () => {
    mount()
    fireEvent.click(tab(/Support/))
    fireEvent.click(header('A customer starts a conversation'))
    const body = screen.getByTestId('launch-step-body-first-win')
    expect(within(body).queryByRole('button', { name: /Skip/ })).toBeNull()
    expect(within(body).getByRole('link', { name: /Messenger/ })).toBeTruthy()
  })

  it('skips a step and brings it back', async () => {
    mount()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Skip Invite your team' }))
    await waitFor(() =>
      expect(hoisted.resolutions).toEqual([
        { data: { taskId: 'invite-team', resolution: 'dismissed' } },
      ])
    )
    cleanup()
    hoisted.status = {
      ...status,
      taskResolutions: {
        product_feedback: { 'invite-team': { resolution: 'dismissed', resolvedAt: AT } },
      },
    }
    mount()
    // Workspace is all done or skipped, so the card opens on the next tab.
    expect(tab(/Workspace/).textContent).not.toContain('/')
    fireEvent.click(tab(/Workspace/))
    fireEvent.click(header('Invite your team'))
    expect(within(header('Invite your team')).getByText('Skipped')).toBeTruthy()
    fireEvent.click(within(panel()).getByRole('button', { name: 'Bring back Invite your team' }))
    await waitFor(() =>
      expect(hoisted.resolutions).toContainEqual({
        data: { taskId: 'invite-team', resolution: null },
      })
    )
  })

  it('stays on the tab a skip settles, so Skipped and Bring it back stay in view', async () => {
    mount()
    expect(tab(/Workspace/)).toHaveAttribute('aria-selected', 'true')
    // The status refetched after the skip has it: Workspace has nothing open left.
    hoisted.status = {
      ...status,
      taskResolutions: {
        product_feedback: { 'invite-team': { resolution: 'dismissed', resolvedAt: AT } },
      },
    }
    fireEvent.click(within(panel()).getByRole('button', { name: 'Skip Invite your team' }))
    await waitFor(() => expect(tab(/Workspace/).textContent).toBe('Workspace'))
    expect(tab(/Workspace/)).toHaveAttribute('aria-selected', 'true')
    expect(
      within(panel()).getByRole('button', { name: 'Bring back Invite your team' })
    ).toBeTruthy()
  })

  it('skips a step from a module the owner did not pick as a goal', async () => {
    mount()
    fireEvent.click(tab(/Help center/))
    fireEvent.click(
      within(panel()).getByRole('button', { name: 'Skip Publish your first article' })
    )
    await waitFor(() =>
      expect(hoisted.resolutions).toEqual([
        { data: { taskId: 'help-article', resolution: 'dismissed' } },
      ])
    )
  })

  it('ticks a module tab once its first customer arrives', () => {
    hoisted.status = { ...status, firstWins: { support: AT } }
    mount()
    expect(tab(/Support/).textContent).toBe('Support')
    expect(within(tab(/Support/)).getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(tab(/Feedback/).textContent).toBe('Feedback1/4')
  })

  it('drops the tab of a module that is turned off', () => {
    hoisted.status = { ...status, features: { ...status.features!, helpCenter: false } }
    mount()
    expect(screen.queryByRole('tab', { name: /Help center/ })).toBeNull()
  })

  it('offers no skip to someone who cannot change the plan', () => {
    hoisted.status = {
      ...status,
      permissions: {
        settingsManage: false,
        boardManage: true,
        memberManage: true,
        brandingManage: true,
        integrationManage: true,
        helpCenterManage: true,
        assistantManage: true,
      },
    }
    mount()
    expect(screen.queryByRole('button', { name: /^Skip/ })).toBeNull()
  })

  it('asks for a workspace admin only when the viewer lacks permission', () => {
    hoisted.status = {
      ...status,
      permissions: {
        settingsManage: true,
        boardManage: true,
        memberManage: false,
        brandingManage: true,
        integrationManage: true,
        helpCenterManage: true,
        assistantManage: true,
      },
    }
    mount()
    // A step the viewer cannot do never decides which tab opens.
    expect(tab(/Workspace/)).toHaveAttribute('aria-selected', 'false')
    fireEvent.click(tab(/Workspace/))
    fireEvent.click(header('Invite your team'))
    expect(screen.getByText('Ask a workspace admin to complete this step.')).toBeTruthy()
  })

  it('records a step done once, the first time the card sees it, never the starting point', async () => {
    mount()
    cleanup()
    hoisted.status = { ...status, memberCount: 2 }
    mount()
    await waitFor(() =>
      expect(stepDone()).toEqual([
        { name: 'launch_step_done', surface: 'launch_plan', actionId: 'invite-team' },
      ])
    )
    cleanup()
    mount()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stepDone()).toHaveLength(1)
  })

  it('replays the tour', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Replay the tour' }))
    expect(hoisted.start).toHaveBeenCalledOnce()
  })
})
