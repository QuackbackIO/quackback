import { nameInitial } from '@/lib/shared/utils/initial'
import { WIDE_LOGO_CLASS } from '@/lib/shared/portal-wide-logo'
import { WideLogo } from './wide-logo'
import { memo, useEffect, useRef, useState } from 'react'
import { Link, useRouter, useRouterState, useRouteContext } from '@tanstack/react-router'
import { useTheme } from 'next-themes'
import { crossHostTabHref, isHelpPath, isTabActive, type PortalNavItem } from './portal-header-nav'
import { usePortalNavItems } from './use-portal-nav-items'
import { isPortalSupportSurfaceEnabled } from '@/lib/shared/support-surfaces'
import { useIntl, FormattedMessage } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { isTeamMember, Role } from '@/lib/shared/roles'
import { Button } from '@/components/ui/button'
import { SIGN_OUT_FAILED, signOutChecked } from '@/lib/client/sign-out-checked'
import { toast } from 'sonner'
import { startOidcSignIn } from '@/lib/client/start-oidc-sign-in'
import { stashSsoAttempt } from '@/lib/client/sso-attempt-stash'
import { signinErrorLanding } from '@/lib/shared/auth-prompt'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Avatar } from '@/components/ui/avatar'
import { UserStatsBar } from '@/components/shared/user-stats'
import {
  ArrowRightStartOnRectangleIcon,
  Cog6ToothIcon,
  ComputerDesktopIcon,
  MoonIcon,
  ShieldCheckIcon,
  SunIcon,
} from '@heroicons/react/24/solid'
import { useAuthPopoverSafe } from '@/components/auth/auth-popover-context'
import {
  hasAnyPortalAuthMethod,
  hasDistinctSignup,
  resolveSoleOidcProvider,
} from '@/components/auth/oauth-buttons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getMyConversationsFn } from '@/lib/server/functions/conversation'
import { PORTAL_MY_CONVERSATIONS_QUERY_KEY } from '@/lib/client/queries/portal-support'
import { removeViewerScopedPortalQueries } from '@/lib/client/queries/portal'
import { useAuthBroadcast } from '@/lib/client/hooks/use-auth-broadcast'
import { NotificationBell } from '@/components/notifications'
import {
  useSectionLinks,
  useSessionContext,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'
import { isSafeCallbackUrl } from '@/lib/shared/routing'
import { usePreviewHelpCenter, usePreviewLogo, usePreviewName } from './preview-draft-context'

interface PortalHeaderProps {
  orgName: string
  /** The name the header shows in the workspace name's place, when one is set. */
  headerName?: string | null
  orgLogo?: string | null
  /** The wide logo, shown alone in place of the square logo and the name. */
  wideLogo?: string | null
  /** The wide logo's dark mode version, shown in its place where the portal is dark. */
  wideLogoDark?: string | null
  /** User's role in the organization (passed from server) */
  userRole?: Role | null
  /** Initial user data for SSR (store values override these after hydration) */
  initialUserData?: {
    name: string | null
    email: string | null
    avatarUrl: string | null
  }
  /** Whether to show the theme toggle (hidden when admin forces a specific theme) */
  showThemeToggle?: boolean
}

export function PortalHeader({
  orgName: workspaceName,
  headerName,
  orgLogo,
  wideLogo,
  wideLogoDark,
  userRole,
  initialUserData,
  showThemeToggle = true,
}: PortalHeaderProps) {
  const intl = useIntl()
  const router = useRouter()
  const headerRef = useStickyHeaderHeight()
  const queryClient = useQueryClient()
  // Each part is selected: the route context is a new object after every
  // navigation, while these stay the same until the viewer or workspace
  // changes. The location is read by the tabs that highlight it.
  const session = useSessionContext()
  const settings = useWorkspaceSettings()
  const registeredAuthProviders = useRouteContext({
    from: '__root__',
    select: (context) => context.registeredAuthProviders,
  })

  const navItems = usePortalNavItems()
  // The Customise page's unsaved Help Center links and logo, in its preview only.
  const previewHelpCenter = usePreviewHelpCenter()
  const previewLogo = usePreviewLogo()
  // The header's own name when it has one; the workspace's everywhere else
  // (emails, sign-in, page titles). The Customise page's unsaved one wins, in its preview only.
  const orgName = usePreviewName() || headerName?.trim() || workspaceName
  // The Customise draft decides which logo shows, the wide one ('custom_logo')
  // or the square one, so a draft can turn a live wide logo off as well as on.
  const shownWide = previewLogo
    ? previewLogo.mode === 'custom_logo'
      ? previewLogo.url
      : null
    : wideLogo
  // Its dark mode version: the draft's own, which may be none, else the saved one.
  const shownWideDark = previewLogo ? (previewLogo.darkUrl ?? null) : wideLogoDark
  const shownLogo =
    previewLogo && previewLogo.mode !== 'custom_logo' ? (previewLogo.url ?? orgLogo) : orgLogo
  const supportEnabled = isPortalSupportSurfaceEnabled(
    settings?.featureFlags,
    settings?.portalConfig
  )

  // Hide Log in / Sign up when no portal sign-in surface is usable.
  // Team members can still reach /admin/login directly. Counts any registered
  // OIDC provider — including a routed-only one with no public button, which a
  // domain user reaches by entering their email — not just the legacy `sso` id.
  const portalAuthEnabled = hasAnyPortalAuthMethod(settings?.publicAuthConfig?.oauth ?? {}, {
    registeredAuthProviders,
    oidcProviders: settings?.publicPortalConfig?.oidcProviders,
  })

  // A separate "Sign up" button only earns its place when sign-up mode actually
  // differs from login — i.e. password auth is on and self-service signup is
  // open. Otherwise magic-link / SSO create the account implicitly and the two
  // buttons do the same thing, so collapse to a single "Log in".
  const showSignup = hasDistinctSignup({
    oauth: settings?.publicAuthConfig?.oauth,
    openSignup: settings?.publicPortalConfig?.openSignup,
  })

  // When the ONLY sign-in method is a single OIDC provider, every sign-in goes
  // through it — so "Log in" / "Sign up" redirect straight to the IdP and skip
  // the email-entry dialog entirely.
  const soleOidcProviderId = resolveSoleOidcProvider(
    registeredAuthProviders,
    settings?.publicAuthConfig?.oauth ?? {}
  )

  const authPopover = useAuthPopoverSafe()
  const openAuthPopover = authPopover?.openAuthPopover

  // Listen for auth success to refetch session and role via router invalidation
  useAuthBroadcast({
    onSuccess: () => {
      // Refresh vote highlights and drop viewer-scoped data (post detail,
      // feed, tag catalog) so a team sign-in gains internal tags.
      queryClient.invalidateQueries({ queryKey: ['votedPosts'] })
      removeViewerScopedPortalQueries(queryClient)
      // Refetch loaders (includes session and userRole) for the new session.
      void router.invalidate()
    },
  })

  // Get user info from session (anonymous sessions don't count as logged in)
  const user = session?.user
  const isLoggedIn = !!user && user.principalType !== 'anonymous'

  // Unread count for the Support tab badge — one light query, shared with the
  // Support pages via the query key. Skipped entirely when signed out.
  const myConversationsQuery = useQuery({
    queryKey: PORTAL_MY_CONVERSATIONS_QUERY_KEY,
    queryFn: () => getMyConversationsFn(),
    enabled: supportEnabled && isLoggedIn,
    staleTime: 30_000,
  })
  const supportUnreadTotal = (myConversationsQuery.data?.conversations ?? []).reduce(
    (sum, c) => sum + (c.unreadCount ?? 0),
    0
  )

  // Use initialUserData (which includes properly fetched avatar from blob storage)
  // falling back to session data
  const name = initialUserData?.name ?? user?.name ?? null
  const email = initialUserData?.email ?? user?.email ?? null
  const avatarUrl = initialUserData?.avatarUrl ?? user?.image ?? null

  // On a section host the session is portal scope, so the role reads as a
  // portal user's, and the admin runs on the primary domain only. The bootstrap
  // sends a teammate there the admin's address on the primary domain instead,
  // and Link renders an absolute address as a plain link: a full page load,
  // with no session carried. On the primary domain it is absent and the link
  // is the router's /admin, as before.
  const primaryAdminUrl = useRouteContext({
    from: '__root__',
    select: (context) => context.primaryAdminUrl,
  })

  // Team members (admin, member) can access admin dashboard
  const canAccessAdmin = isLoggedIn && (isTeamMember(userRole) || !!primaryAdminUrl)

  // Skip the sign-in dialog for a single-IdP workspace: go straight to the
  // OIDC provider (same redirect the dialog's "Continue" path uses), returning
  // to the current page afterwards. Stash + errorCallbackURL route callback
  // failures back into the sign-in dialog (with link-conflict recovery for
  // account_not_linked) instead of Better-Auth's bare error page.
  const redirectToSoleProvider = () => {
    if (!soleOidcProviderId) return
    const pathname = router.state.location.pathname
    stashSsoAttempt({
      providerId: soleOidcProviderId,
      providerType: 'oidc',
      callbackUrl: pathname,
    })
    void startOidcSignIn({
      providerId: soleOidcProviderId,
      callbackURL: pathname,
      errorCallbackURL: signinErrorLanding(pathname),
    })
  }

  const handleSignOut = async () => {
    // A refused sign-out leaves the visitor signed in: say so, and stay put.
    if (!(await signOutChecked())) {
      toast.error(intl.formatMessage(SIGN_OUT_FAILED))
      return
    }
    // Clear user-scoped caches: vote highlights, and every viewer-scoped
    // payload (a team member's internal tags must not outlive their session).
    queryClient.invalidateQueries({ queryKey: ['votedPosts'] })
    removeViewerScopedPortalQueries(queryClient)
    router.invalidate() // Refetch session
    router.navigate({ to: '/' })
  }

  // Auth/admin buttons. Plain elements rather than a component declared in
  // here: a component declared in render is a new type each time, so every
  // render of the header would tear these menus down and build them again.
  const authButtons = (
    <div className="flex items-center">
      {/* Theme Toggle (when admin allows user choice) */}
      {showThemeToggle && <ThemeToggle />}

      {/* Admin Button (visible for team members) */}
      {canAccessAdmin && (
        <Button variant="outline" size="sm" asChild className="ms-1 me-2">
          <Link to={primaryAdminUrl ?? '/admin'} search={{}}>
            <ShieldCheckIcon className="me-2 h-4 w-4" />
            <FormattedMessage id="portal.header.auth.admin" defaultMessage="Admin" />
          </Link>
        </Button>
      )}

      {/* Notification Bell (logged in users only) */}
      {isLoggedIn && <NotificationBell popoverSide="bottom" className="me-1" />}

      {/* Auth Buttons */}
      {isLoggedIn ? (
        // Logged-in user - show user dropdown
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="relative h-9 w-9 rounded-full"
              aria-label={intl.formatMessage({
                id: 'portal.header.auth.accountMenu',
                defaultMessage: 'Open account menu',
              })}
            >
              <Avatar className="h-9 w-9" src={avatarUrl} name={name} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>
              <div className="flex flex-col space-y-1">
                <p className="text-sm font-medium">{name}</p>
                <p className="text-xs text-muted-foreground">{email}</p>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <div className="px-2 py-2">
              <UserStatsBar />
            </div>
            <DropdownMenuSeparator />
            {canAccessAdmin && (
              <DropdownMenuItem asChild>
                <Link to={primaryAdminUrl ?? '/admin'} search={{}}>
                  <ShieldCheckIcon className="me-2 h-4 w-4" />
                  <FormattedMessage id="portal.header.auth.admin" defaultMessage="Admin" />
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild>
              <Link to="/settings">
                <Cog6ToothIcon className="me-2 h-4 w-4" />
                <FormattedMessage id="portal.header.auth.settings" defaultMessage="Settings" />
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleSignOut}>
              <ArrowRightStartOnRectangleIcon className="me-2 h-4 w-4" />
              <FormattedMessage id="portal.header.auth.signOut" defaultMessage="Sign out" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : openAuthPopover && portalAuthEnabled ? (
        // Anonymous user with auth popover available. Show "Sign up" only when it
        // leads somewhere different from "Log in" (see hasDistinctSignup);
        // otherwise the sole "Log in" button becomes the primary CTA.
        <div className="flex items-center gap-2">
          <Button
            variant={showSignup ? 'ghost' : 'default'}
            size="sm"
            onClick={() =>
              soleOidcProviderId ? redirectToSoleProvider() : openAuthPopover({ mode: 'login' })
            }
          >
            <FormattedMessage id="portal.header.auth.logIn" defaultMessage="Log in" />
          </Button>
          {showSignup && (
            <Button
              size="sm"
              data-qb-edit="colours"
              onClick={() =>
                soleOidcProviderId ? redirectToSoleProvider() : openAuthPopover({ mode: 'signup' })
              }
            >
              <FormattedMessage id="portal.header.auth.signUp" defaultMessage="Sign up" />
            </Button>
          )}
        </div>
      ) : null}
    </div>
  )

  // One row: the logo, the tabs beside it, the account controls at the end.
  // On a phone the tabs take a row of their own below, scrolling sideways.
  return (
    // A banner landmark, so the logo and account controls sit in one.
    <header
      ref={headerRef}
      data-qb-edit="header"
      className="portal-header sticky top-0 z-40 w-full py-2 border-b border-[var(--header-border)] bg-[var(--header-background)] shadow-sm"
    >
      <div className="max-w-6xl mx-auto w-full px-4 sm:px-6">
        <div data-header-row="" className="flex flex-wrap items-center gap-x-4 xl:flex-nowrap">
          <Link
            to="/"
            data-qb-edit="logo"
            className="portal-header__logo flex h-12 shrink-0 items-center gap-2"
          >
            {shownWide ? (
              // A wordmark carries the name, so it stands alone, on phones too.
              <WideLogo
                src={shownWide}
                darkSrc={shownWideDark}
                alt={orgName}
                className={WIDE_LOGO_CLASS}
              />
            ) : shownLogo ? (
              <img
                src={shownLogo}
                alt={orgName}
                className="h-8 w-8 [border-radius:calc(var(--radius)*0.6)]"
              />
            ) : (
              <div className="h-8 w-8 [border-radius:calc(var(--radius)*0.6)] bg-primary flex items-center justify-center text-primary-foreground font-semibold">
                {nameInitial(orgName)}
              </div>
            )}
            {!shownWide && (
              <span
                title={orgName}
                className="portal-header__name font-heading font-semibold hidden sm:block max-w-[18ch] truncate text-[var(--header-foreground)]"
              >
                {orgName}
              </span>
            )}
          </Link>
          <div className="order-last -mx-1 mt-1 basis-full overflow-x-auto px-1 scrollbar-none md:overflow-visible xl:order-none xl:mt-0 xl:min-w-0 xl:flex-1 xl:basis-auto">
            <Navigation
              navItems={navItems}
              helpHeaderLinks={
                previewHelpCenter?.headerLinks ?? settings?.helpCenterConfig?.headerLinks
              }
              supportUnreadTotal={supportUnreadTotal}
            />
          </div>
          <div className="ms-auto shrink-0 xl:ms-0">{authButtons}</div>
        </div>
      </div>
    </header>
  )
}

const navItemClass = (isActive: boolean) =>
  cn(
    'portal-nav__item shrink-0 whitespace-nowrap px-2.5 py-2 text-sm font-medium transition-colors [border-radius:calc(var(--radius)*0.8)]',
    isActive
      ? 'portal-nav__item--active bg-[var(--nav-active-background)] text-[var(--nav-active-foreground)]'
      : 'text-[var(--nav-inactive-color)] hover:text-[var(--nav-active-foreground)] hover:bg-[var(--nav-active-background)]/50'
  )

function Navigation({
  navItems,
  helpHeaderLinks,
  supportUnreadTotal,
}: {
  navItems: PortalNavItem[]
  helpHeaderLinks: { label: string; url: string }[] | undefined
  supportUnreadTotal: number
}) {
  // Admin-configured help center links render beside the built-in nav on help
  // pages only. External URLs open in a new tab; root-relative paths stay
  // in-tab. Legacy configs predate the field, hence the `?? []`.
  const onHelpPages = useRouterState({ select: (s) => isHelpPath(s.location.pathname) })
  const helpLinks = onHelpPages ? (helpHeaderLinks ?? []).slice(0, 3) : []

  return (
    <nav
      data-qb-edit="nav"
      className="portal-nav flex items-center gap-1 whitespace-nowrap md:flex-wrap md:whitespace-normal"
    >
      {navItems.map((item) => {
        if (item.kind === 'link') {
          return (
            <a
              key={item.id}
              href={item.href}
              target={item.newTab ? '_blank' : undefined}
              rel="noopener noreferrer"
              className={navItemClass(false)}
            >
              <span>{item.label}</span>
            </a>
          )
        }
        return (
          <NavTab
            key={item.id}
            item={item}
            unread={item.type === 'support' ? supportUnreadTotal : 0}
          />
        )
      })}
      {helpLinks.map((link) => {
        // `//host` starts with / but is another site.
        const external = !isSafeCallbackUrl(link.url)
        return (
          <a
            key={link.url}
            href={link.url}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
            className={navItemClass(false)}
          >
            <span>{link.label}</span>
          </a>
        )
      })}
    </nav>
  )
}

type BuiltInNavItem = Extract<PortalNavItem, { kind: 'builtin' }>

/**
 * A tab. It follows the location on its own, so a navigation renders only the
 * tabs it highlights, and is memoized on what it shows, so the header
 * rendering again (a navigation draft in the branding preview, a new unread
 * count) renders only the tabs that changed.
 */
const NavTab = memo(
  function NavTab({ item, unread }: { item: BuiltInNavItem; unread: number }) {
    const intl = useIntl()
    // A tab for a section served on another host (help.acme.com) is a plain
    // link there: a client-side navigation would never reach the server. A
    // signed-in viewer goes through the sign-in handoff on that host.
    const signedIn = useSessionContext()?.user != null
    const crossHostHref = crossHostTabHref(item.type, item.to, useSectionLinks(), { signedIn })
    const isActive = useRouterState({
      select: (s) => !crossHostHref && isTabActive(item.to, s.location.pathname),
    })
    const label =
      item.label ?? intl.formatMessage({ id: item.messageId, defaultMessage: item.defaultMessage })
    const badge = unread > 0 && (
      <span
        className="ms-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold leading-[18px] text-primary-foreground"
        aria-label={intl.formatMessage(
          {
            id: 'portal.support.unreadBadge',
            defaultMessage: '{count} unread',
          },
          { count: unread }
        )}
      >
        {unread > 99 ? '99+' : unread}
      </span>
    )
    return crossHostHref ? (
      <a href={crossHostHref} className={navItemClass(false)}>
        <span>{label}</span>
        {badge}
      </a>
    ) : (
      <Link to={item.to} className={navItemClass(isActive)}>
        <span>{label}</span>
        {badge}
      </Link>
    )
  },
  (prev, next) =>
    prev.unread === next.unread &&
    prev.item.type === next.item.type &&
    prev.item.to === next.item.to &&
    prev.item.label === next.item.label &&
    prev.item.messageId === next.item.messageId &&
    prev.item.defaultMessage === next.item.defaultMessage
)

/**
 * The header sticks to the top of the page. Its height (the logo, the tabs and
 * any custom CSS set it) is published as --portal-header-height, so what else
 * sticks sits below it and anchor jumps land clear of it.
 */
function useStickyHeaderHeight() {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const header = ref.current
    if (!header) return
    const root = document.documentElement
    const publish = () =>
      root.style.setProperty('--portal-header-height', `${header.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(header)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--portal-header-height')
    }
  }, [])
  return ref
}

/** Compact theme toggle dropdown for the header. */
function ThemeToggle() {
  const intl = useIntl()
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)

  // The saved choice is only known in the browser. Until then the button
  // shows System, the default, so the header is complete on first paint and
  // nothing shifts when the stored theme is read.
  useEffect(() => {
    setMounted(true)
  }, [])

  const themeOptions = [
    {
      value: 'system',
      label: intl.formatMessage({ id: 'portal.header.theme.system', defaultMessage: 'System' }),
      icon: ComputerDesktopIcon,
    },
    {
      value: 'light',
      label: intl.formatMessage({ id: 'portal.header.theme.light', defaultMessage: 'Light' }),
      icon: SunIcon,
    },
    {
      value: 'dark',
      label: intl.formatMessage({ id: 'portal.header.theme.dark', defaultMessage: 'Dark' }),
      icon: MoonIcon,
    },
  ] as const

  const currentTheme = (mounted && themeOptions.find((t) => t.value === theme)) || themeOptions[0]
  const CurrentIcon = currentTheme.icon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-9 w-9">
          <CurrentIcon className="h-4 w-4" />
          <span className="sr-only">
            {intl.formatMessage({
              id: 'portal.header.theme.toggleLabel',
              defaultMessage: 'Toggle theme',
            })}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {themeOptions.map((t) => (
          <DropdownMenuItem
            key={t.value}
            onClick={() => setTheme(t.value)}
            className={cn(mounted && theme === t.value && 'bg-accent')}
          >
            <t.icon className="me-2 h-4 w-4" />
            {t.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
