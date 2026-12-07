// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { useState, type ReactNode } from 'react'
import { act, render, screen, fireEvent, cleanup } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { renderToString } from 'react-dom/server'

// vi.hoisted ensures these mocks are available when the vi.mock factory runs
// (vi.mock calls are hoisted above imports by the Vitest transformer).
const {
  mockGetRouteContext,
  mockOpenAuthPopover,
  mockSocial,
  mockResolveSole,
  mockHasAny,
  mockHasDistinctSignup,
  mockInvalidateQueries,
  mockRemoveQueries,
  mockSignOut,
  mockNavigate,
  mockToastError,
  linkRenders,
} = vi.hoisted(() => ({
  mockGetRouteContext: vi.fn(),
  mockOpenAuthPopover: vi.fn(),
  mockSocial: vi.fn(),
  mockResolveSole: vi.fn((): string | null => null),
  mockHasAny: vi.fn((): boolean => false),
  mockHasDistinctSignup: vi.fn((): boolean => true),
  mockInvalidateQueries: vi.fn(() => Promise.resolve()),
  mockRemoveQueries: vi.fn(() => Promise.resolve()),
  mockSignOut: vi.fn((): Promise<unknown> =>
    Promise.resolve({ data: { success: true }, error: null })
  ),
  mockNavigate: vi.fn(),
  mockToastError: vi.fn(),
  // The label (or target) of each Link render, to tell which tabs rendered.
  linkRenders: [] as string[],
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({
    invalidate: vi.fn(),
    navigate: mockNavigate,
    state: { location: { pathname: '/' } },
  }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: '/' } }),
  useRouteContext: (opts?: { select?: (context: unknown) => unknown }) =>
    opts?.select ? opts.select(mockGetRouteContext()) : mockGetRouteContext(),
  Link: ({
    to,
    children,
    className,
    ...rest
  }: {
    to: string
    children: React.ReactNode
    className?: string
    [key: string]: unknown
  }) => {
    // The label's words, also when they sit in an element of their own.
    const words = (node: React.ReactNode): string =>
      typeof node === 'string'
        ? node
        : Array.isArray(node)
          ? node.map(words).join('')
          : node && typeof node === 'object' && 'props' in node
            ? words((node.props as { children?: React.ReactNode }).children)
            : ''
    const text = words(children)
    linkRenders.push(text || to)
    return (
      <a href={to} className={className} {...(rest as React.HTMLAttributes<HTMLAnchorElement>)}>
        {children}
      </a>
    )
  },
}))

vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'system', setTheme: vi.fn() }),
}))

vi.mock('@/components/auth/auth-popover-context', () => ({
  useAuthPopoverSafe: () => ({ openAuthPopover: mockOpenAuthPopover }),
}))

vi.mock('@/components/auth/oauth-buttons', () => ({
  hasAnyPortalAuthMethod: () => mockHasAny(),
  resolveSoleOidcProvider: () => mockResolveSole(),
  hasDistinctSignup: () => mockHasDistinctSignup(),
}))

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: null }),
  useQueryClient: () => ({
    invalidateQueries: mockInvalidateQueries,
    removeQueries: mockRemoveQueries,
  }),
}))

vi.mock('@/lib/server/functions/conversation', () => ({
  getMyConversationsFn: vi.fn(),
}))

vi.mock('@/lib/client/hooks/use-auth-broadcast', () => ({
  useAuthBroadcast: () => {},
}))

vi.mock('sonner', () => ({ toast: { error: mockToastError, success: vi.fn() } }))

vi.mock('@/lib/client/auth-client', () => ({
  signOut: mockSignOut,
  authClient: { signIn: { social: mockSocial } },
}))

vi.mock('@/components/notifications', () => ({
  NotificationBell: () => null,
}))

vi.mock('@/components/shared/user-stats', () => ({
  UserStatsBar: () => null,
}))

import { PortalHeader } from '../portal-header'
import { PreviewDraftProvider, type PortalPreviewDraft } from '../preview-draft-context'
import { VIEWER_SCOPED_PORTAL_QUERY_KEYS } from '@/lib/client/queries/portal'
import { DEFAULT_FEATURE_FLAGS, getProductFlagUpdate } from '@/lib/shared/types/settings'

const loggedInSession = {
  user: {
    id: 'usr_1',
    name: 'Test User',
    email: 'test@example.com',
    image: null,
    principalType: 'user',
  },
}

function renderHeader({
  userRole,
  isLoggedIn,
  workspaceName = 'Acme',
  route = {},
}: {
  userRole?: 'admin' | 'member' | 'user' | null
  isLoggedIn: boolean
  workspaceName?: string
  /** More of the root route context, as the bootstrap sends it. */
  route?: Record<string, unknown>
}) {
  mockGetRouteContext.mockReturnValue({
    ...route,
    session: isLoggedIn ? loggedInSession : null,
    settings: {
      name: workspaceName,
      headerDisplayName: 'Unused header',
      headerDisplayMode: 'logo_only',
    },
    registeredAuthProviders: [],
  })

  return render(
    <IntlProvider locale="en" defaultLocale="en">
      {/* showThemeToggle=false removes the theme dropdown trigger so the only
          remaining button is the avatar / user-dropdown trigger */}
      <PortalHeader orgName={workspaceName} userRole={userRole} showThemeToggle={false} />
    </IntlProvider>
  )
}

describe('PortalHeader: the wide logo', () => {
  afterEach(() => cleanup())

  const WIDE = '/api/storage/header-logos/2026/11/abc-wordmark.svg'
  const SQUARE = '/api/storage/logos/2026/11/abc-mark.png'

  function renderWith(props: { wideLogo?: string | null; orgLogo?: string | null }) {
    mockGetRouteContext.mockReturnValue({
      session: null,
      settings: { name: 'Acme', headerDisplayMode: 'custom_logo' },
      registeredAuthProviders: [],
    })
    return render(
      <IntlProvider locale="en" defaultLocale="en">
        <PortalHeader orgName="Acme" showThemeToggle={false} {...props} />
      </IntlProvider>
    )
  }

  it('shows the wide logo in place of the square logo and the name', () => {
    renderWith({ wideLogo: WIDE, orgLogo: SQUARE })
    const logo = screen.getByRole('img', { name: 'Acme' })
    expect(logo).toHaveAttribute('src', WIDE)
    expect(logo.className).toMatch(/\bh-8\b/)
    expect(logo.className).toMatch(/\bw-auto\b/)
    expect(logo.className).toMatch(/max-w-\[180px\]/)
    expect(logo.className).toMatch(/\bobject-contain\b/)
    // A wordmark is the brand's own shape: no rounded crop.
    expect(logo.className).not.toMatch(/radius|rounded/)
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
    expect(document.querySelector(`img[src="${SQUARE}"]`)).toBeNull()
  })

  it('keeps the wide logo on a phone, where the name is hidden', () => {
    renderWith({ wideLogo: WIDE, orgLogo: SQUARE })
    const logo = screen.getByRole('img', { name: 'Acme' })
    expect(logo.className).not.toMatch(/(^|\s)hidden(\s|$)/)
    expect(logo.className).not.toMatch(/sm:block/)
  })

  it('shows the square logo and the name without one', () => {
    renderWith({ wideLogo: null, orgLogo: SQUARE })
    expect(screen.getByRole('img', { name: 'Acme' })).toHaveAttribute('src', SQUARE)
    expect(screen.getByText('Acme')).toBeInTheDocument()
  })

  function renderDraft(
    logo: PortalPreviewDraft['logo'],
    props: { wideLogo?: string | null; orgLogo?: string | null }
  ) {
    mockGetRouteContext.mockReturnValue({
      session: null,
      settings: { name: 'Acme' },
      registeredAuthProviders: [],
    })
    return render(
      <IntlProvider locale="en" defaultLocale="en">
        <PreviewDraftProvider draft={{ logo }} css="">
          <PortalHeader orgName="Acme" showThemeToggle={false} {...props} />
        </PreviewDraftProvider>
      </IntlProvider>
    )
  }

  it("draws the Customise draft's wide logo before it is published", () => {
    renderDraft({ url: WIDE, mode: 'custom_logo' }, { wideLogo: null, orgLogo: SQUARE })
    const logo = screen.getByRole('img', { name: 'Acme' })
    expect(logo).toHaveAttribute('src', WIDE)
    expect(logo.className).toMatch(/max-w-\[180px\]/)
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
  })

  it('shows the square icon and the name when the draft turns a live wide logo off', () => {
    renderDraft({ url: SQUARE, mode: 'logo_and_name' }, { wideLogo: WIDE, orgLogo: SQUARE })
    expect(screen.getByRole('img', { name: 'Acme' })).toHaveAttribute('src', SQUARE)
    expect(document.querySelector(`img[src="${WIDE}"]`)).toBeNull()
    expect(screen.getByText('Acme')).toBeInTheDocument()
  })
})

describe('PortalHeader — Admin dropdown item', () => {
  afterEach(() => cleanup())

  it('renders the workspace name after an update, with legacy header values present', () => {
    const view = renderHeader({ isLoggedIn: false })
    expect(screen.getByText('Acme')).toBeInTheDocument()
    expect(screen.queryByText('Unused header')).not.toBeInTheDocument()
    view.rerender(
      <IntlProvider locale="en" defaultLocale="en">
        <PortalHeader orgName="Acme team" showThemeToggle={false} />
      </IntlProvider>
    )
    expect(screen.getByText('Acme team')).toBeInTheDocument()
    expect(screen.queryByText('Acme')).not.toBeInTheDocument()
    expect(screen.queryByText('Unused header')).not.toBeInTheDocument()
  })

  it('shows an Admin item in the user dropdown for team members', async () => {
    renderHeader({ userRole: 'admin', isLoggedIn: true })
    // The avatar button is the only button in the header (theme toggle off,
    // NotificationBell mocked away, standalone Admin renders as a link).
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    expect(await screen.findByRole('menuitem', { name: /admin/i })).toBeInTheDocument()
  })

  it('links Admin on the page on the primary domain', async () => {
    renderHeader({ userRole: 'admin', isLoggedIn: true, route: { baseUrl: 'https://acme.com' } })
    expect(screen.getByRole('link', { name: /admin/i }).getAttribute('href')).toBe('/admin')
    fireEvent.click(screen.getByRole('button'))
    const item = await screen.findByRole('menuitem', { name: /admin/i })
    expect(item.getAttribute('href')).toBe('/admin')
  })

  // On a section host the session is portal scope, so the role reads as a
  // portal user's; the bootstrap sends a teammate the admin's address instead.
  const onSectionHost = {
    baseUrl: 'https://acme.com',
    sectionLinks: {
      hosts: { feedback: 'https://feedback.acme.com' },
      here: 'https://feedback.acme.com',
    },
  }

  it('links a teammate on a section host to the admin on the primary domain', async () => {
    renderHeader({
      userRole: 'user',
      isLoggedIn: true,
      route: { ...onSectionHost, primaryAdminUrl: 'https://acme.com/admin' },
    })
    // The button in the header...
    expect(screen.getByRole('link', { name: /admin/i }).getAttribute('href')).toBe(
      'https://acme.com/admin'
    )
    // ...and the item in the account menu.
    fireEvent.click(screen.getByRole('button'))
    const item = await screen.findByRole('menuitem', { name: /admin/i })
    expect(item.getAttribute('href')).toBe('https://acme.com/admin')
  })

  it('shows a portal user on a section host no Admin', async () => {
    renderHeader({ userRole: 'user', isLoggedIn: true, route: onSectionHost })
    expect(screen.queryByRole('link', { name: /admin/i })).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    await screen.findByRole('menuitem', { name: /settings/i })
    expect(screen.queryByRole('menuitem', { name: /admin/i })).toBeNull()
  })

  it('shows a visitor who is not signed in on a section host no Admin', () => {
    renderHeader({
      userRole: null,
      isLoggedIn: false,
      route: { ...onSectionHost, primaryAdminUrl: 'https://acme.com/admin' },
    })
    expect(screen.queryByRole('link', { name: /admin/i })).toBeNull()
  })

  it('hides the Admin item for portal users', async () => {
    renderHeader({ userRole: 'user', isLoggedIn: true })
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    // Wait for the dropdown to open (Settings will appear), then confirm
    // no Admin menuitem is present.
    await screen.findByRole('menuitem', { name: /settings/i })
    expect(screen.queryByRole('menuitem', { name: /admin/i })).toBeNull()
  })
})

describe('PortalHeader — sign-out cache hygiene', () => {
  beforeEach(() => {
    mockInvalidateQueries.mockClear()
    mockRemoveQueries.mockClear()
    mockSignOut.mockClear()
  })
  afterEach(() => cleanup())

  it('removes (not merely invalidates) every viewer-scoped cache so internal tags do not outlive a team session', async () => {
    renderHeader({ userRole: 'admin', isLoggedIn: true })
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /log out|sign out/i }))
    await vi.waitFor(() => expect(mockSignOut).toHaveBeenCalled())

    // Loaders read through ensureQueryData, which serves retained-but-stale
    // data, and a reset would restore initialData; only removal actually
    // drops the team-scoped payloads.
    await vi.waitFor(() => {
      const removedKeys = mockRemoveQueries.mock.calls.map(
        (call) => (call as unknown as [{ queryKey: unknown[] }])[0].queryKey
      )
      expect(removedKeys).toEqual(expect.arrayContaining([...VIEWER_SCOPED_PORTAL_QUERY_KEYS]))
    })
    expect(VIEWER_SCOPED_PORTAL_QUERY_KEYS).toEqual(
      expect.arrayContaining([
        ['portal', 'tags'],
        ['portal', 'data'],
        ['portal', 'post'],
        ['portal', 'roadmaps'],
        ['portal', 'roadmapPosts'],
        ['publicPosts'],
      ])
    )
  })
})

describe('PortalHeader: a sign-out that fails', () => {
  beforeEach(() => {
    mockSignOut.mockReset()
    mockNavigate.mockClear()
    mockToastError.mockClear()
    mockRemoveQueries.mockClear()
  })
  afterEach(() => cleanup())

  async function clickSignOut() {
    renderHeader({ userRole: 'user', isLoggedIn: true })
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(await screen.findByRole('menuitem', { name: /log out|sign out/i }))
    await vi.waitFor(() => expect(mockSignOut).toHaveBeenCalled())
  }

  it('says so when the server refuses it, and stays signed in where it is', async () => {
    mockSignOut.mockResolvedValue({
      data: null,
      error: { status: 403, code: 'INVALID_ORIGIN', message: 'Invalid origin' },
    })
    await clickSignOut()
    await vi.waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Couldn't sign you out. Try again.")
    )
    expect(mockNavigate).not.toHaveBeenCalled()
    expect(mockRemoveQueries).not.toHaveBeenCalled()
  })

  it('says so when the request fails', async () => {
    mockSignOut.mockRejectedValue(new TypeError('Failed to fetch'))
    await clickSignOut()
    await vi.waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith("Couldn't sign you out. Try again.")
    )
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('goes home with no error when it works', async () => {
    mockSignOut.mockResolvedValue({ data: { success: true }, error: null })
    await clickSignOut()
    await vi.waitFor(() => expect(mockNavigate).toHaveBeenCalledWith({ to: '/' }))
    expect(mockToastError).not.toHaveBeenCalled()
  })
})

describe('PortalHeader — single-IdP redirect', () => {
  beforeEach(() => {
    mockOpenAuthPopover.mockClear()
    mockSocial.mockClear()
    mockHasAny.mockReturnValue(true) // the portal has a usable sign-in method
    mockResolveSole.mockReturnValue(null)
    mockHasDistinctSignup.mockReturnValue(true)
  })
  afterEach(() => cleanup())

  it('redirects straight to the sole OIDC provider on Log in, skipping the dialog', () => {
    mockResolveSole.mockReturnValue('oidc_entra')
    renderHeader({ userRole: null, isLoggedIn: false })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))
    expect(mockSocial).toHaveBeenCalledWith(expect.objectContaining({ provider: 'oidc_entra' }))
    expect(mockOpenAuthPopover).not.toHaveBeenCalled()
  })

  it('opens the dialog on Log in when more than one method exists', () => {
    mockResolveSole.mockReturnValue(null)
    renderHeader({ userRole: null, isLoggedIn: false })
    fireEvent.click(screen.getByRole('button', { name: /log in/i }))
    expect(mockOpenAuthPopover).toHaveBeenCalledWith(expect.objectContaining({ mode: 'login' }))
    expect(mockSocial).not.toHaveBeenCalled()
  })
})

describe('PortalHeader — Sign up button visibility', () => {
  beforeEach(() => {
    mockOpenAuthPopover.mockClear()
    mockHasAny.mockReturnValue(true)
    mockResolveSole.mockReturnValue(null)
  })
  afterEach(() => cleanup())

  it('shows both Log in and Sign up when sign-up is a distinct flow', () => {
    mockHasDistinctSignup.mockReturnValue(true)
    renderHeader({ userRole: null, isLoggedIn: false })
    expect(screen.getByRole('button', { name: /log in/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /sign up/i })).toBeInTheDocument()
  })

  it('shows only Log in when sign-up would lead to the same form', () => {
    mockHasDistinctSignup.mockReturnValue(false)
    renderHeader({ userRole: null, isLoggedIn: false })
    expect(screen.getByRole('button', { name: /log in/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /sign up/i })).toBeNull()
  })
})

describe('PortalHeader branding preview drafts', () => {
  afterEach(() => cleanup())

  // The admin's branding preview streams unsaved drafts into the portal. The
  // header shows only the navigation draft, so a stylesheet or welcome-card
  // edit renders none of it. The header asks which sign-in methods exist once
  // per render, which counts its renders.
  it('renders again for a navigation draft only, and then only the tab it changed', () => {
    mockGetRouteContext.mockReturnValue({
      session: null,
      settings: {
        featureFlags: { ...DEFAULT_FEATURE_FLAGS, ...getProductFlagUpdate('feedback', true) },
      },
      registeredAuthProviders: [],
    })
    const drafts: {
      setDraft?: (draft: Omit<PortalPreviewDraft, 'css'>) => void
      setCss?: (css: string) => void
    } = {}
    function Preview({ children }: { children: ReactNode }) {
      const [draft, setDraft] = useState<Omit<PortalPreviewDraft, 'css'>>({})
      const [css, setCss] = useState('')
      drafts.setDraft = setDraft
      drafts.setCss = setCss
      return (
        <PreviewDraftProvider draft={draft} css={css}>
          {children}
        </PreviewDraftProvider>
      )
    }
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <Preview>
          <PortalHeader orgName="Acme" showThemeToggle={false} />
        </Preview>
      </IntlProvider>
    )
    const renders = () => mockHasAny.mock.calls.length
    const settled = renders()
    expect(screen.getByRole('link', { name: 'Roadmap' })).toBeInTheDocument()

    act(() => drafts.setCss!(':root { --font-sans: Inter; }'))
    act(() =>
      drafts.setDraft!({
        welcomeCard: { body: { type: 'doc', content: [{ type: 'paragraph' }] } },
      })
    )
    expect(renders()).toBe(settled)

    linkRenders.length = 0
    act(() =>
      drafts.setDraft!({
        nav: {
          items: [
            { id: 'feedback', type: 'feedback' },
            { id: 'roadmap', type: 'roadmap', label: 'Plans' },
          ],
        },
      })
    )
    expect(renders()).toBe(settled + 1)
    expect(screen.getByRole('link', { name: 'Plans' })).toBeInTheDocument()
    expect(linkRenders).toContain('Plans')
    expect(linkRenders).not.toContain('Feedback')
    expect(linkRenders).not.toContain('Changelog')
  })
})

describe('PortalHeader — first paint', () => {
  it('server-renders the theme toggle, so it does not pop in and shift the header', () => {
    renderHeader({ isLoggedIn: false })
    cleanup()
    const html = renderToString(
      <IntlProvider locale="en" defaultLocale="en">
        <PortalHeader orgName="Acme" />
      </IntlProvider>
    )
    expect(html).toContain('Toggle theme')
  })
})
