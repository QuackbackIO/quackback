// @vitest-environment happy-dom
import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, render, cleanup, screen, fireEvent, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import userEvent from '@testing-library/user-event'

import { TooltipProvider } from '@/components/ui/tooltip'
import { SearchPaletteContext } from '../ask/search-palette'

const openPalette = vi.fn()
const searchContext = { open: openPalette }

// Injected by Vite at build time (see vite.config.ts `define`); absent in vitest.
vi.stubGlobal('__APP_VERSION__', '0.0.0-test')

// vi.hoisted so the mock is ready when the hoisted vi.mock factory runs.
const { mockGetRouteContext, mockRole } = vi.hoisted(() => ({
  mockGetRouteContext: vi.fn(),
  mockRole: { current: 'admin' as 'admin' | 'member' },
}))

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: () => mockRole.current === 'admin',
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: '/admin/feedback' } }),
  useRouteContext: (opts?: { select?: (context: unknown) => unknown }) =>
    opts?.select ? opts.select(mockGetRouteContext()) : mockGetRouteContext(),
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string
    children: React.ReactNode
    [key: string]: unknown
  }) => (
    <a href={to} {...(rest as React.HTMLAttributes<HTMLAnchorElement>)}>
      {children}
    </a>
  ),
}))

vi.mock('@tanstack/react-query', () => ({
  useMutation: () => ({ mutate: vi.fn() }),
  useQuery: ({ queryKey, enabled }: { queryKey?: unknown[]; enabled?: boolean }) => {
    if (Array.isArray(queryKey) && queryKey.includes('owner-workspaces')) {
      ownerWorkspacesQueryEnabled.current = enabled !== false
      if (enabled === false) return { data: undefined }
      return { data: mockBillingEnabled.current ? mockSiblings.current : undefined }
    }
    if (Array.isArray(queryKey) && queryKey[0] === 'admin' && queryKey[1] === 'onboarding') {
      // What a page that loads the launch status left in the cache.
      if (enabled !== false) launchQueryEnabled.current = true
      return { data: mockLaunchStatus.current }
    }
    if (Array.isArray(queryKey) && queryKey.includes('moderationStatus')) {
      moderationQueryEnabled.current = enabled !== false
      if (enabled === false) return { data: undefined }
      return { data: { enabled: true, pendingCount: mockPending.current } }
    }
    return { data: undefined }
  },
  useQueryClient: () => ({ getQueryData: () => undefined }),
  queryOptions: (opts: unknown) => opts,
}))

vi.mock('@/lib/client/auth-client', () => ({ signOut: vi.fn() }))

vi.mock('@/components/notifications', () => ({ NotificationBell: () => null }))

vi.mock('@/lib/server/functions/conversation', () => ({ setAgentAvailabilityFn: vi.fn() }))

const {
  mockSiblings,
  mockBillingEnabled,
  mockPending,
  moderationQueryEnabled,
  mockLaunchStatus,
  launchQueryEnabled,
  ownerWorkspacesQueryEnabled,
} = vi.hoisted(() => ({
  ownerWorkspacesQueryEnabled: { current: false },
  mockLaunchStatus: { current: undefined as unknown },
  launchQueryEnabled: { current: false },
  mockPending: { current: 0 },
  moderationQueryEnabled: { current: null as boolean | null },
  mockSiblings: {
    current: [] as Array<{ instanceId: string; displayName: string; url: string | null }>,
  },
  mockBillingEnabled: { current: false },
}))

vi.mock('@/lib/server/functions/owner-workspaces', () => ({
  listOwnerWorkspacesFn: vi.fn(async () => mockSiblings.current),
  openOwnerWorkspaceFn: vi.fn(),
}))

import { AdminSidebar, buildRailItems } from '../admin-sidebar'
import { CloudQuackbackWidget } from '@/components/shared/cloud-quackback-widget'
import { DEFAULT_FEATURE_FLAGS } from '@/lib/shared/types/settings'
import { ALL_PERMISSIONS, PERMISSIONS, SYSTEM_ROLE_PERMISSIONS } from '@/lib/shared/permissions'

function renderSidebar(
  userRole: 'admin' | 'member',
  opts: {
    flags?: Record<string, boolean>
    name?: string
    permissions?: string[]
    cloudEnabled?: boolean
    githubStarPrompt?: boolean
    planNotice?: import('@/lib/server/domains/settings/tier-limits.types').PlanNotice
    locale?: string
    messages?: Record<string, string>
  } = {}
) {
  mockRole.current = userRole
  mockGetRouteContext.mockReturnValue({
    permissions: opts.permissions ?? (userRole === 'admin' ? ALL_PERMISSIONS : []),
    session: { user: { id: 'user_1', name: 'Test', email: 'test@example.com', image: null } },
    cloudEnabled: opts.cloudEnabled ?? false,
    githubStarPrompt: opts.githubStarPrompt ?? false,
    settings: {
      featureFlags: opts.flags ?? {},
      brandingData: opts.name ? { name: opts.name } : undefined,
    },
    userRole,
    billingEnabled: mockBillingEnabled.current,
  })
  return render(
    <IntlProvider locale={opts.locale ?? 'en'} messages={opts.messages ?? {}}>
      <TooltipProvider>
        <SearchPaletteContext.Provider value={searchContext}>
          <AdminSidebar planNotice={opts.planNotice ?? null} />
        </SearchPaletteContext.Provider>
      </TooltipProvider>
    </IntlProvider>
  )
}

describe('AdminSidebar: workspace switcher', () => {
  afterEach(() => {
    mockSiblings.current = []
    mockBillingEnabled.current = false
    ownerWorkspacesQueryEnabled.current = false
    cleanup()
  })

  it('is absent, and not asked for, for a teammate who cannot manage settings', () => {
    // A custom inbox-only role: the server would refuse the workspace list.
    mockBillingEnabled.current = true
    mockSiblings.current = [
      { instanceId: 'inst_south', displayName: 'South', url: 'https://south.example.com' },
    ]
    renderSidebar('member', {
      permissions: [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW],
    })
    expect(ownerWorkspacesQueryEnabled.current).toBe(false)
    expect(screen.queryByRole('button', { name: 'Switch workspace' })).toBeNull()
  })

  it('is absent when cloud is off', () => {
    mockBillingEnabled.current = false
    mockSiblings.current = [
      {
        instanceId: 'inst_south',
        displayName: 'South',
        url: 'https://south63792f.quackback.co.uk',
      },
    ]
    renderSidebar('admin')
    expect(screen.queryByRole('button', { name: 'Switch workspace' })).toBeNull()
  })

  it('is absent when the owner has no other workspaces', () => {
    mockBillingEnabled.current = true
    mockSiblings.current = []
    renderSidebar('admin')
    expect(screen.queryByRole('button', { name: 'Switch workspace' })).toBeNull()
  })

  it('lists sibling names and friendly URLs, never a generated host', () => {
    mockBillingEnabled.current = true
    mockSiblings.current = [
      {
        instanceId: 'inst_south',
        displayName: 'South',
        url: 'https://south63792f.quackback.co.uk',
      },
      {
        instanceId: 'inst_raw',
        displayName: 'Untitled workspace',
        url: 'https://ws-4a048e07941c5e7840e986c0.quackback.co.uk',
      },
    ]
    renderSidebar('admin')
    expect(screen.getByRole('button', { name: 'Switch workspace' })).toBeTruthy()
    expect(screen.queryByText(/ws-4a048e07941c5e7840e986c0/)).toBeNull()
  })
})

const ALL_ON = {
  ...DEFAULT_FEATURE_FLAGS,
  feedback: true,
  supportInbox: true,
  changelog: true,
  helpCenter: true,
  statusPage: true,
}

describe('buildRailItems', () => {
  it('orders Home, Feedback, Roadmap, Changelog, Support, Help center, Status, Analytics, Users', () => {
    const items = buildRailItems(ALL_ON, ALL_PERMISSIONS)
    expect(items.map((i) => [i.label.defaultMessage, i.href])).toEqual([
      ['Home', '/admin'],
      ['Feedback', '/admin/feedback'],
      ['Roadmap', '/admin/roadmap'],
      ['Changelog', '/admin/changelog'],
      ['Support', '/admin/inbox'],
      ['Help center', '/admin/help-center'],
      ['Status', '/admin/status'],
      ['Analytics', '/admin/analytics'],
      ['Users', '/admin/users'],
    ])
  })

  it('keeps Home when every product is off', () => {
    const items = buildRailItems({}, ALL_PERMISSIONS)
    expect(items.map((i) => i.label.defaultMessage)).toEqual(['Home', 'Analytics', 'Users'])
  })

  it('leaves out the pages a support-only custom role cannot open', () => {
    const billingAgent = [
      PERMISSIONS.CONVERSATION_VIEW,
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.CONVERSATION_SET_STATUS,
    ]
    // No roadmap.manage, so no Roadmap: its board opens on the roadmap list.
    expect(buildRailItems(ALL_ON, billingAgent).map((i) => i.label.defaultMessage)).toEqual([
      'Home',
      'Support',
    ])
  })

  it('leaves out Roadmap for a role that cannot list roadmaps, and Support for one that cannot list conversations or tickets', () => {
    const triager = [PERMISSIONS.POST_VIEW_PRIVATE, PERMISSIONS.POST_SET_STATUS]
    expect(buildRailItems(ALL_ON, triager).map((i) => i.label.defaultMessage)).toEqual([
      'Home',
      'Feedback',
    ])
    expect(
      buildRailItems(ALL_ON, [...triager, PERMISSIONS.ROADMAP_MANAGE]).map(
        (i) => i.label.defaultMessage
      )
    ).toEqual(['Home', 'Feedback', 'Roadmap'])
    expect(
      buildRailItems(ALL_ON, [PERMISSIONS.TICKET_VIEW]).map((i) => i.label.defaultMessage)
    ).toEqual(['Home', 'Support'])
  })

  it('leaves out Help center and Roadmap for the built-in Contributor, which cannot manage them', () => {
    expect(
      buildRailItems(ALL_ON, SYSTEM_ROLE_PERMISSIONS.contributor).map((i) => i.label.defaultMessage)
    ).toEqual(['Home', 'Feedback', 'Changelog', 'Support', 'Status', 'Analytics', 'Users'])
  })

  it('shows Status to a role that only manages the page', () => {
    expect(
      buildRailItems(ALL_ON, [PERMISSIONS.STATUS_PAGE_MANAGE]).map((i) => i.label.defaultMessage)
    ).toContain('Status')
  })

  it('matches Home on its own path only', () => {
    const items = buildRailItems(ALL_ON, ALL_PERMISSIONS)
    expect(items.find((i) => i.label.defaultMessage === 'Home')!.exact).toBe(true)
    expect(items.filter((i) => i.exact).length).toBe(1)
  })
})

describe('AdminSidebar: Home logo', () => {
  afterEach(() => cleanup())

  it('sends the org logo to Overview', () => {
    const { container } = renderSidebar('admin')
    expect(container.querySelector('aside a[href="/admin"]')).toBeTruthy()
    expect(container.querySelectorAll('a[href="/admin/getting-started"]').length).toBe(0)
  })

  it('does not add a Getting Started rocket for admins or members', () => {
    const admin = renderSidebar('admin')
    expect(admin.container.querySelectorAll('a[href="/admin/getting-started"]').length).toBe(0)
    cleanup()
    const member = renderSidebar('member')
    expect(member.container.querySelectorAll('a[href="/admin/getting-started"]').length).toBe(0)
  })
})

describe('AdminSidebar: settings entry', () => {
  afterEach(() => cleanup())

  it('shows Settings to admins', () => {
    const { container } = renderSidebar('admin')
    expect(container.querySelectorAll('a[href="/admin/settings"]').length).toBeGreaterThan(0)
  })

  it('shows Settings to the Manager preset', () => {
    const permissions = [...SYSTEM_ROLE_PERMISSIONS.manager]
    const { container } = renderSidebar('member', { permissions })
    expect(container.querySelectorAll('a[href="/admin/settings"]').length).toBeGreaterThan(0)
  })

  it('shows Settings to the Contributor preset', () => {
    const permissions = [...SYSTEM_ROLE_PERMISSIONS.contributor]
    const { container } = renderSidebar('member', { permissions })
    expect(container.querySelectorAll('a[href="/admin/settings"]').length).toBeGreaterThan(0)
  })

  it('hides Settings from a custom role whose permissions open no settings page', () => {
    const permissions = [PERMISSIONS.POST_CREATE, PERMISSIONS.CONVERSATION_REPLY]
    const { container } = renderSidebar('member', { permissions })
    expect(container.querySelectorAll('a[href="/admin/settings"]').length).toBe(0)
  })

  it('shows Settings to an assistant manager, who has no legacy admin role', () => {
    const { container } = renderSidebar('member', { permissions: [PERMISSIONS.AI_CUSTOMER_MANAGE] })
    expect(container.querySelectorAll('a[href="/admin/settings"]').length).toBeGreaterThan(0)
  })

  it('shows Settings to a workflow manager only while the Support inbox is on', () => {
    // Workflows are read under routing.manage and changed under workflow.manage.
    const permissions = [PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.ROUTING_MANAGE]
    const on = renderSidebar('member', { permissions, flags: { supportInbox: true } })
    expect(on.container.querySelectorAll('a[href="/admin/settings"]').length).toBeGreaterThan(0)
    cleanup()
    const off = renderSidebar('member', { permissions, flags: { supportInbox: false } })
    expect(off.container.querySelectorAll('a[href="/admin/settings"]').length).toBe(0)
  })
})

describe('AdminSidebar: labeled rail', () => {
  afterEach(() => cleanup())

  it('always shows full menu labels, whatever the stored appearance says', () => {
    for (const stored of [undefined, 'legacy', 'refined'] as const) {
      mockRole.current = 'admin'
      mockGetRouteContext.mockReturnValue({
        permissions: ALL_PERMISSIONS,
        session: { user: { name: 'Test', email: 'test@example.com', image: null } },
        settings: { featureFlags: {}, visualTheme: stored },
        visualTheme: stored,
        userRole: 'admin',
        billingEnabled: false,
      })
      const { container } = render(
        <IntlProvider locale="en" messages={{}}>
          <TooltipProvider>
            <SearchPaletteContext.Provider value={searchContext}>
              <AdminSidebar />
            </SearchPaletteContext.Provider>
          </TooltipProvider>
        </IntlProvider>
      )
      expect(container.querySelector('[data-admin-rail][data-labeled]')).toBeTruthy()
      expect(
        container.querySelectorAll('[data-admin-rail-item][data-labeled]').length
      ).toBeGreaterThan(0)
      expect(container.querySelector('aside a[href="/admin/settings"]')?.textContent).toContain(
        'Settings'
      )
      expect(container.querySelector('aside')?.className).toContain('w-56')
      expect(container.querySelector('aside')?.className).not.toContain('w-14')
      cleanup()
    }
  })
})

describe('AdminSidebar: AI & Automation', () => {
  afterEach(() => cleanup())

  it('has no rail item: the pages live under Settings', () => {
    const { container } = renderSidebar('admin', { flags: ALL_ON })
    expect(container.querySelector('a[href^="/admin/automation"]')).toBeNull()
    expect(container.textContent).not.toContain('AI & Automation')
  })
})

describe('AdminSidebar rail', () => {
  afterEach(() => {
    mockPending.current = 0
    cleanup()
  })

  it('has a labelled Home item pointing at /admin', () => {
    const { container } = renderSidebar('admin', { flags: ALL_ON })
    expect(container.querySelector('aside nav a[href="/admin"]')?.textContent).toContain('Home')
  })

  it('shows the pending moderation count on Feedback only when above zero', () => {
    mockPending.current = 3
    const withCount = renderSidebar('admin', { flags: ALL_ON })
    const feedback = withCount.container.querySelector('aside nav a[href="/admin/feedback"]')!
    expect(feedback.textContent).toContain('3')
    expect(feedback.textContent).toContain('3 waiting for review')
    expect(
      withCount.container.querySelector('aside nav a[href="/admin/roadmap"]')!.textContent
    ).not.toMatch(/\d/)
    cleanup()
    mockPending.current = 0
    const none = renderSidebar('admin', { flags: ALL_ON })
    expect(none.container.querySelector('aside nav a[href="/admin/feedback"]')!.textContent).toBe(
      'Feedback'
    )
  })

  it('asks for the pending moderation count only with the post.approve permission', () => {
    mockPending.current = 3
    moderationQueryEnabled.current = null
    const member = renderSidebar('member', {
      flags: ALL_ON,
      permissions: [PERMISSIONS.POST_VIEW_PRIVATE],
    })
    expect(moderationQueryEnabled.current).toBe(false)
    expect(member.container.querySelector('aside nav a[href="/admin/feedback"]')!.textContent).toBe(
      'Feedback'
    )
    cleanup()
    renderSidebar('admin', { flags: ALL_ON })
    expect(moderationQueryEnabled.current).toBe(true)
  })

  it('links only to the pages the viewer can open, in the rail and the mobile menu', async () => {
    const { fireEvent } = await import('@testing-library/react')
    const { container } = renderSidebar('member', {
      flags: ALL_ON,
      permissions: [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW],
    })
    for (const closed of [
      '/admin/feedback',
      '/admin/roadmap',
      '/admin/changelog',
      '/admin/help-center',
      '/admin/status',
      '/admin/analytics',
      '/admin/users',
    ]) {
      expect(container.querySelector(`aside nav a[href="${closed}"]`)).toBeNull()
    }
    expect(container.querySelector('aside nav a[href="/admin/inbox"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const dialog = await screen.findByRole('dialog')
    const menu = [...dialog.querySelectorAll('nav a')].map((a) => a.getAttribute('href'))
    expect(menu).toContain('/admin/inbox')
    expect(menu).toEqual(
      expect.not.arrayContaining([
        '/admin/feedback',
        '/admin/roadmap',
        '/admin/users',
        '/admin/help-center',
      ])
    )
  })

  it('uses a solid icon for Status', () => {
    const { container } = renderSidebar('admin', { flags: ALL_ON })
    const svg = container.querySelector('aside nav a[href="/admin/status"] svg')!
    expect(svg.getAttribute('fill')).toBe('currentColor')
  })

  it('titles the mobile menu with the workspace name', async () => {
    const { fireEvent } = await import('@testing-library/react')
    renderSidebar('admin', { flags: ALL_ON, name: 'Acme Feedback' })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const title = await screen.findByRole('dialog')
    expect(title.textContent).toContain('Acme Feedback')
    expect(title.textContent).not.toContain('Quackback')
  })

  it('lists Home first in the mobile menu', async () => {
    const { fireEvent } = await import('@testing-library/react')
    renderSidebar('admin', { flags: ALL_ON })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const dialog = await screen.findByRole('dialog')
    const links = [...dialog.querySelectorAll('nav a')].map((a) => a.getAttribute('href'))
    expect(links.slice(0, 3)).toEqual(['/admin', '/admin/feedback', '/admin/roadmap'])
  })
})

it('shows a running trial quietly in the footer, and nothing there without a notice', () => {
  renderSidebar('admin', {
    planNotice: {
      label: 'Pro trial',
      expiresAt: new Date(Date.now() + 14 * 86_400_000 - 60_000).toISOString(),
      actionUrl: '/admin/settings/billing',
    },
  })
  expect(screen.getByRole('link', { name: 'Pro trial · 14 days' })).toBeTruthy()
  cleanup()
  renderSidebar('admin')
  expect(screen.queryByText(/Pro trial/)).toBeNull()
  cleanup()
})

it('opens the shared palette from the sidebar search button, the one tour stop', () => {
  const { container } = renderSidebar('admin')
  fireEvent.click(screen.getAllByRole('button', { name: 'Search' })[0]!)
  expect(openPalette).toHaveBeenCalledOnce()
  expect(container.ownerDocument.querySelectorAll('[data-tour="search"]')).toHaveLength(1)
  cleanup()
})

describe('AdminSidebar: help and the phone menu', () => {
  afterEach(() => {
    localStorage.clear()
    cleanup()
  })

  it('offers Contact us in Help on cloud, opening the help launcher it hides', async () => {
    const calls: unknown[][] = []
    window.Quackback = ((...args: unknown[]) => calls.push(args)) as never
    renderSidebar('admin', { cloudEnabled: true })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Help' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Contact us' }))
    expect(calls).toContainEqual(['open'])
    delete window.Quackback
  })

  it('marks Help while our support has replied and the reply is unread', () => {
    renderSidebar('admin', { cloudEnabled: true })
    // A portal-scoped session: the launcher loads without identifying anyone.
    const ctx = mockGetRouteContext() as { session: object }
    mockGetRouteContext.mockReturnValue({
      ...ctx,
      session: { ...ctx.session, session: { scope: 'portal' } },
    })
    render(
      <IntlProvider locale="en" messages={{}}>
        <CloudQuackbackWidget launcherHidden />
      </IntlProvider>
    )
    const queue = (window.Quackback as unknown as { q: unknown[][] }).q
    const on = queue.find((args) => args[0] === 'on' && args[1] === 'unread')
    const handler = on![2] as (e: Record<string, number>) => void
    expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy()

    act(() => handler({ count: 1, messages: 1, changelog: 0, tickets: 0 }))
    expect(screen.getByRole('button', { name: 'Help New reply from support' })).toBeTruthy()

    act(() => handler({ count: 0, messages: 0, changelog: 0, tickets: 0 }))
    expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy()
    delete window.Quackback
  })

  it('has no Contact us where there is no help launcher', async () => {
    renderSidebar('admin', { cloudEnabled: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Help' }))
    expect(await screen.findByRole('menuitem', { name: 'Documentation' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Contact us' })).toBeNull()
  })

  it('links to the GitHub repo from Help only where the star prompt is allowed', async () => {
    renderSidebar('admin', { githubStarPrompt: true })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Help' }))
    const link = await screen.findByRole('menuitem', { name: 'Star on GitHub' })
    expect(link.getAttribute('href')).toBe('https://github.com/QuackbackIO/quackback')
  })

  it('has no GitHub link on Cloud or when switched off', async () => {
    renderSidebar('admin', { cloudEnabled: true, githubStarPrompt: false })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Help' }))
    expect(await screen.findByRole('menuitem', { name: 'Documentation' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Star on GitHub' })).toBeNull()
  })

  it('offers the Launch plan beside the tour in the launch window, and only then', async () => {
    const now = Date.now()
    mockLaunchStatus.current = {
      hasBoards: true,
      hasPublicBoard: true,
      memberCount: 1,
      hasBranding: false,
      goals: ['product_feedback'],
      launchWindow: {
        startsAt: new Date(now - 86_400_000).toISOString(),
        endsAt: new Date(now + 13 * 86_400_000).toISOString(),
      },
      inLaunchWindow: true,
    }
    launchQueryEnabled.current = false
    renderSidebar('admin')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Help' }))
    const plan = await screen.findByRole('menuitem', { name: 'Launch plan' })
    expect(plan).toHaveAttribute('href', '/admin/getting-started')
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent)
    expect(items.indexOf('Launch plan')).toBe(items.indexOf('Replay the tour') + 1)
    // The sidebar is on every admin page: it reads the status, never loads it.
    expect(launchQueryEnabled.current).toBe(false)
    cleanup()

    mockLaunchStatus.current = {
      ...(mockLaunchStatus.current as object),
      launchWindow: null,
      inLaunchWindow: false,
    }
    renderSidebar('admin')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Help' }))
    await screen.findByRole('menuitem', { name: 'Documentation' })
    expect(screen.queryByRole('menuitem', { name: 'Launch plan' })).toBeNull()
    mockLaunchStatus.current = undefined
  })

  it('carries the launch plan and the trial in the phone menu, and names Changelog once', () => {
    localStorage.setItem(
      'quackback:launch-plan-dock:v2:user_1',
      JSON.stringify({ done: 2, total: 3, shown: true })
    )
    renderSidebar('admin', {
      flags: { feedback: true, changelog: true },
      planNotice: {
        label: 'Pro trial',
        expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
        actionUrl: '/admin/settings/billing',
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const menu = screen.getByRole('dialog')
    expect(within(menu).getByRole('link', { name: /2 of 3/ })).toHaveAttribute(
      'href',
      '/admin/getting-started'
    )
    expect(within(menu).getByRole('link', { name: 'Launch plan' })).toHaveAttribute(
      'href',
      '/admin/getting-started'
    )
    expect(within(menu).getByText(/Pro trial/)).toBeTruthy()
    expect(within(menu).getAllByText('Changelog')).toHaveLength(1)
  })
})

describe('AdminSidebar: language', () => {
  afterEach(() => cleanup())

  it('names the rail items in the workspace language', async () => {
    const de = (await import('@/locales/de.json')).default as Record<string, string>
    renderSidebar('admin', { flags: ALL_ON, locale: 'de', messages: de })
    const rail = document.querySelector('aside nav[data-tour="products"]') as HTMLElement
    expect(rail.textContent).toContain(de['admin.nav.home'])
    expect(rail.textContent).toContain(de['admin.nav.helpCenter'])
    expect(rail.textContent).not.toContain('Help center')
    expect(document.querySelector('aside')?.textContent).toContain(de['admin.nav.settings'])
    expect(document.querySelector('aside')?.textContent).not.toContain('View portal')
    expect(document.querySelector('aside')?.getAttribute('lang')).toBe('de')
  })
})
