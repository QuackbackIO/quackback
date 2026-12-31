import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { EASE, usePresence } from './widget-presence'
import {
  ArrowLeftIcon,
  ArrowsPointingInIcon,
  ArrowsPointingOutIcon,
  XMarkIcon,
  HomeIcon,
  ChatBubbleLeftRightIcon,
  LightBulbIcon,
  NewspaperIcon,
  QuestionMarkCircleIcon,
  TicketIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/solid'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { Avatar } from '@/components/ui/avatar'
import { UserStatsBar } from '@/components/shared/user-stats'
import { getWidgetAuthHeaders, generateOneTimeToken } from '@/lib/client/widget-auth'
import { widgetGetUserStatsFn } from '@/lib/server/functions/widget/user'
import { canDeliverUserData, sendToHost } from '@/lib/client/widget-bridge'
import { useWidgetAuth } from './widget-auth-provider'
import { useMessengerUnreadState, useRefreshSummaryOnUnreadChange } from './use-messenger-unread'
import { useChangelogUnread } from './use-changelog-unread'
import { useWhatsNewAnnouncement } from './whats-new'
import { useReplyPreviewAnnouncement, useUnreadReplies, type ReplyAlerts } from './reply-preview'
import { useTicketStageBadge } from './use-ticket-stage-badge'
import { hasOpenSuggestionPopup } from '@/components/ui/suggestion-popup-marker'

import { type WidgetTab, type EnabledTabs, homeEnabled, visibleTabsForVisitor } from './widget-nav'
export type { WidgetTab }

const TAB_CONFIG: {
  tab: WidgetTab
  icon: typeof LightBulbIcon
  labelId: string
  defaultLabel: string
}[] = [
  { tab: 'home', icon: HomeIcon, labelId: 'widget.shell.tab.home', defaultLabel: 'Home' },
  {
    tab: 'messages',
    icon: ChatBubbleLeftRightIcon,
    labelId: 'widget.shell.tab.messages',
    defaultLabel: 'Messages',
  },
  {
    tab: 'tickets',
    icon: TicketIcon,
    labelId: 'widget.shell.tab.tickets',
    defaultLabel: 'Tickets',
  },
  {
    tab: 'feedback',
    icon: LightBulbIcon,
    labelId: 'widget.shell.tab.feedback',
    defaultLabel: 'Feedback',
  },
  {
    tab: 'help',
    icon: QuestionMarkCircleIcon,
    labelId: 'widget.shell.tab.help',
    defaultLabel: 'Help',
  },
  {
    tab: 'changelog',
    icon: NewspaperIcon,
    labelId: 'widget.shell.tab.changelog',
    defaultLabel: 'Changelog',
  },
]

interface PortalAccessProps {
  /** Whether the portal is set to private visibility. */
  isPrivate: boolean
  /** Whether widget sign-in is enabled on this portal. */
  widgetSignIn: boolean
}

interface WidgetShellProps {
  orgSlug: string
  activeTab: WidgetTab
  onTabChange: (tab: WidgetTab) => void
  onBack?: () => void
  enabledTabs?: EnabledTabs
  /** Portal access config used to decide whether to show the "Go to portal" CTA. */
  portalAccess?: PortalAccessProps
  /**
   * The portal's own origin (e.g. "https://feedback.example.com"), resolved
   * server-side from BASE_URL. Used for the widget-handoff URL so the CTA
   * always points at the portal host, not at the widget iframe's origin (which
   * may differ in self-hosted setups where the widget is served from a
   * separate domain).
   */
  portalOrigin?: string
  /** Workspace logo shown top-left on Home (null hides it). */
  logoUrl?: string | null
  /** Extra header content beside the back button (e.g. the messenger thread's
   *  assistant identity), keeping the widget to a single header row. */
  headerContent?: ReactNode
  /** Full-panel backdrop layer (the Home hero) rendered behind the header row
   *  and body; the tab bar stays solid above it. */
  backdrop?: ReactNode
  /** Hide the bottom tab bar (immersive views like the conversation thread). */
  hideTabBar?: boolean
  /** Whether the host panel is expanded for the current view — the tab bar's
   *  return fade waits for the panel's shrink transition to settle. */
  panelExpanded?: boolean
  /** Manual panel-size control beside the close button (expandable views on
   *  desktop hosts only). Collapsing is sticky — it turns auto-expansion off. */
  expandControl?: { expanded: boolean; onToggle: () => void }
  /** The workspace announces unread changelog entries in a card above the
   *  closed launcher. */
  announceUpdates?: boolean
  /** How an unread reply shows above the closed launcher. */
  replyAlerts?: ReplyAlerts
  /** Flash the reply in the host page's tab title while it is hidden. */
  titleAlerts?: boolean
  /** Self-hosted always shows the badge. Cloud hides it only after purchase. */
  showPoweredBy?: boolean
  children: ReactNode
}

export function WidgetShell({
  orgSlug,
  activeTab,
  onTabChange,
  onBack,
  enabledTabs = { feedback: true, changelog: false, help: false, messages: false },
  portalAccess,
  portalOrigin,
  logoUrl = null,
  headerContent,
  backdrop,
  hideTabBar = false,
  panelExpanded = false,
  expandControl,
  announceUpdates = false,
  replyAlerts = 'preview',
  titleAlerts = false,
  showPoweredBy = true,
  children,
}: WidgetShellProps) {
  const intl = useIntl()
  // Tickets whose stage moved since the requester last opened the Tickets tab
  // badge the launcher (and the tab icon) until they do. Also tells us whether
  // this visitor has any tickets — the bar never shows an empty Tickets tab,
  // and withholds the slot (keeping the rest of the bar stable) until known.
  const { unread: ticketStageUnread, hasTickets } = useTicketStageBadge(
    enabledTabs.tickets ?? false
  )
  const tabsToShow = visibleTabsForVisitor(enabledTabs, hasTickets)
  const showTabBar = tabsToShow.length > 1 && !hideTabBar
  // Total unread across all the visitor's conversations, for the Messages tab
  // badge (only fetched when that tab is actually shown).
  const messagesOn = enabledTabs.messages ?? false
  const { total: messengerUnreadTotal, newestReplyId: newestUnreadReplyId } =
    useMessengerUnreadState(messagesOn, { background: messagesOn && titleAlerts })
  useRefreshSummaryOnUnreadChange(messengerUnreadTotal, homeEnabled(enabledTabs))
  const messengerUnread = messengerUnreadTotal ?? 0
  // Newly published changelog entries badge the launcher until the visitor
  // opens the changelog surface (which advances their seen marker).
  const {
    unread: changelogUnread,
    announced: announcedChangelog,
    ready: changelogReady,
  } = useChangelogUnread(enabledTabs.changelog ?? false)
  // The newest unread entry the card may announce also reaches the host for
  // the card above the closed launcher, when the workspace turns that on. An
  // entry kept out of the card still counts towards the badge.
  const { sessionVersion } = useWidgetAuth()
  useWhatsNewAnnouncement(announceUpdates && (enabledTabs.changelog ?? false), {
    ready: changelogReady,
    count: announcedChangelog.count,
    newest: announcedChangelog.newest,
    more: announcedChangelog.more,
    session: sessionVersion,
  })
  // The newest unread replies reach the host for its message event, and for
  // the reply preview and the tab title as the workspace chooses.
  const unreadReplies = useUnreadReplies(messagesOn, messengerUnread, newestUnreadReplyId)
  useReplyPreviewAnnouncement(
    { enabled: messagesOn, replyAlerts, titleAlerts },
    { ...unreadReplies, session: sessionVersion }
  )
  // Mirror the combined total to the host so the floating launcher shows the
  // same badge while the widget is closed (the iframe keeps polling even when
  // hidden).
  useEffect(() => {
    sendToHost({
      type: 'quackback:unread',
      count: messengerUnread + changelogUnread + ticketStageUnread,
      messages: messengerUnread,
      changelog: changelogUnread,
      tickets: ticketStageUnread,
    })
  }, [messengerUnread, changelogUnread, ticketStageUnread])
  // When the bar was hidden for an EXPANDED view, its return waits for the
  // host panel's shrink transition (~520ms) before fading in; returning from
  // a compact immersive view (the thread) fades back almost immediately.
  const hiddenWhileExpandedRef = useRef(false)
  useEffect(() => {
    if (hideTabBar) hiddenWhileExpandedRef.current = panelExpanded
  }, [hideTabBar, panelExpanded])
  // The exit reads panelExpanded as it starts, so it sees the view that hid
  // the bar. On expand the panel grows, so the bar clears the frame at once —
  // a lingering fade would sit awkwardly over the growing canvas; the compact
  // immersive thread keeps a short fade out.
  const tabBar = usePresence<HTMLDivElement>(showTabBar, (el) =>
    panelExpanded
      ? null
      : el.animate({ opacity: 0 }, { duration: 160, easing: EASE.easeIn, fill: 'forwards' })
  )
  // The bar fades in when it comes back, never on the first paint. Set once
  // the first bar has fully left, so a bar mid-exit never gains the entrance.
  const [tabBarEntrance, setTabBarEntrance] = useState(!showTabBar)
  if (!tabBar.mounted && !tabBarEntrance) setTabBarEntrance(true)
  const { user, isIdentified, hmacRequired, canPortalHandoff, closeWidget } = useWidgetAuth()

  const onHome = activeTab === 'home' && !onBack

  // Global Escape closes the widget — but only when nothing closer owns the
  // key. A focused field (search box, composer) gets the first press: it
  // either handles it itself (and preventDefaults) or is blurred, so a second
  // press closes. Popovers (Radix Select, menus) preventDefault on dismiss;
  // that runs in the target phase, after this capture listener, so the check
  // is deferred to a microtask, after the whole dispatch has finished.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      // Captured before the editor runs: dismissing a slash / emoji / mention
      // popup removes it from the DOM synchronously, so by the microtask it
      // is already gone.
      const suggestionWasOpen = hasOpenSuggestionPopup()
      queueMicrotask(() => {
        const target = e.target instanceof HTMLElement ? e.target : null
        if (target?.isContentEditable) {
          // The press was spent closing a suggestion popup: keep the draft
          // focused. Otherwise ProseMirror swallows Escape (preventDefault)
          // without doing anything visible, so the composer would trap the
          // key: blur it and let the next press close.
          if (suggestionWasOpen) return
          target.blur()
          return
        }
        if (e.defaultPrevented) return
        if (target?.closest('input, textarea, select, [role="dialog"]')) {
          target.blur()
          return
        }
        closeWidget()
      })
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [closeWidget])

  // "Go to portal" CTA — shown only when ALL three conditions hold:
  //   1. The visitor is HMAC-verified (hmacRequired=true and they are identified)
  //   2. The portal is private
  //   3. widgetSignIn is enabled
  const showPortalCta =
    hmacRequired &&
    isIdentified &&
    (portalAccess?.isPrivate ?? false) &&
    (portalAccess?.widgetSignIn ?? false)
  const [portalCtaError, setPortalCtaError] = useState(false)
  const handleGoToPortal = useCallback(async () => {
    setPortalCtaError(false)
    const origin = portalOrigin || window.location.origin
    // Teammates skip OTT mint entirely — a portal cookie would replace a
    // dashboard login. Send them to the site unsigned. So does a host the
    // one-time sign-in link cannot reach right now (its origin not yet known,
    // or opaque): the link is never sent to any origin.
    if (!canPortalHandoff || !canDeliverUserData()) {
      sendToHost({ type: 'quackback:navigate', url: `${origin}/?auth=signin` })
      return
    }
    const ott = await generateOneTimeToken()
    if (!ott) {
      setPortalCtaError(true)
      return
    }
    // The host may have become unreachable while the token was minted.
    if (!canDeliverUserData()) {
      sendToHost({ type: 'quackback:navigate', url: `${origin}/?auth=signin` })
      return
    }
    // Prefer the server-resolved portal origin so the handoff URL targets the
    // portal host — not the widget iframe's origin, which may differ in
    // self-hosted setups where the widget is served from a separate domain.
    const portalUrl = `${origin}/auth/widget-handoff?ott=${encodeURIComponent(ott)}`
    sendToHost({ type: 'quackback:navigate', url: portalUrl })
  }, [canPortalHandoff, portalOrigin])

  return (
    // A full-screen panel can meet a side cutout. A frame reads
    // env(safe-area-inset-*) as zero; the host page's side insets arrive as
    // --qb-safe-left and --qb-safe-right, so the header, content and tab bar
    // stay clear of it. Loaded as the top page, env() applies directly.
    <div
      data-visitor=""
      className="relative flex flex-col h-full bg-background text-foreground overflow-x-hidden pl-[max(env(safe-area-inset-left,0px),var(--qb-safe-left,0px))] pr-[max(env(safe-area-inset-right,0px),var(--qb-safe-right,0px))]"
    >
      {/* The Home hero backdrop fills the panel behind the header row and
          body; the header/content render transparently over it. */}
      {backdrop}
      {/* Keep the header out from under the notch or status bar: the host
          page's (see widget-host-safe-area), or the widget's own when it is
          the top page, as in an app's web view. */}
      <div
        aria-hidden
        className="relative z-10 shrink-0 h-[max(env(safe-area-inset-top,0px),var(--qb-safe-top,0px))]"
      />
      {/* z-20, above the body's z-10: the user menu opens down from this row
          and must paint over the content below, a later sibling. */}
      <div className="relative z-20 flex items-center justify-between gap-2 px-4 py-3 shrink-0">
        {/* Left: back button on detail views; workspace logo on Home. min-w-0 so
            header content (presence copy) truncates instead of pushing the
            right-zone controls. */}
        <div className="flex min-w-0 items-center gap-1">
          {onHome && logoUrl && (
            <img src={logoUrl} alt="" className="h-6 max-w-[120px] object-contain" />
          )}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-muted transition-colors"
              aria-label={intl.formatMessage({
                id: 'widget.shell.aria.goBack',
                defaultMessage: 'Go back',
              })}
            >
              <ArrowLeftIcon className="rtl:-scale-x-100 w-5 h-5 text-muted-foreground" />
            </button>
          )}
          {headerContent}
        </div>

        {/* Center: the title is absolutely centered on the header midpoint so it
            keeps its natural width (never squeezed by the right-zone controls),
            and only truncates via max-w if a long localized title would actually
            reach them. Detail views (with a back button) render their own heading
            in the body, so the title is suppressed there. */}
        {!onBack && activeTab !== 'home' && (
          <h2 className="pointer-events-none absolute left-1/2 max-w-[55%] -translate-x-1/2 truncate text-center text-base font-semibold text-foreground">
            {activeTab === 'feedback' ? (
              <FormattedMessage id="widget.shell.heading.feedback" defaultMessage="Post feedback" />
            ) : activeTab === 'messages' ? (
              <FormattedMessage id="widget.shell.heading.messages" defaultMessage="Messages" />
            ) : activeTab === 'tickets' ? (
              <FormattedMessage id="widget.shell.heading.tickets" defaultMessage="Your tickets" />
            ) : activeTab === 'help' ? (
              <FormattedMessage id="widget.shell.heading.help" defaultMessage="Help & Support" />
            ) : (
              <FormattedMessage id="widget.shell.heading.changelog" defaultMessage="What's new" />
            )}
          </h2>
        )}

        {/* Right: portal CTA, user menu, and the always-present close. */}
        <div className="flex items-center gap-1">
          {showPortalCta && (
            <button
              type="button"
              onClick={handleGoToPortal}
              className="flex items-center gap-1 px-2 h-8 rounded-md text-xs font-medium text-primary-ink hover:bg-primary/10 transition-colors"
              aria-label={intl.formatMessage({
                id: 'widget.shell.aria.goToPortal',
                defaultMessage: 'Go to portal',
              })}
            >
              <FormattedMessage id="widget.shell.goToPortal" defaultMessage="Portal" />
              <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
            </button>
          )}
          {user && <UserAvatarPopover user={user} />}
          {expandControl && (
            <button
              type="button"
              onClick={expandControl.onToggle}
              className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted transition-colors"
              aria-label={
                expandControl.expanded
                  ? intl.formatMessage({
                      id: 'widget.shell.aria.collapse',
                      defaultMessage: 'Collapse widget',
                    })
                  : intl.formatMessage({
                      id: 'widget.shell.aria.expand',
                      defaultMessage: 'Expand widget',
                    })
              }
            >
              {expandControl.expanded ? (
                <ArrowsPointingInIcon className="w-4.5 h-4.5 text-muted-foreground" />
              ) : (
                <ArrowsPointingOutIcon className="w-4.5 h-4.5 text-muted-foreground" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={closeWidget}
            className="flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-muted"
            aria-label={intl.formatMessage({
              id: 'widget.shell.aria.close',
              defaultMessage: 'Close feedback widget',
            })}
          >
            <XMarkIcon className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>
      </div>

      {portalCtaError && (
        <p className="px-4 pb-1 text-[11px] text-destructive">
          <FormattedMessage
            id="widget.shell.goToPortal.error"
            defaultMessage="Couldn't generate sign-in link, please try again"
          />
        </p>
      )}

      <div className="relative z-10 flex-1 overflow-hidden min-h-0">{children}</div>

      {/* Bottom tab bar + footer — solid so the hero backdrop never bleeds through. */}
      <div
        className="relative z-10 border-t border-border/40 shrink-0 bg-background"
        // A frame reads env(safe-area-inset-bottom) as zero; the host page's
        // inset arrives as --qb-safe-bottom, so the tab bar and footer clear
        // a home indicator or an edge-to-edge system bar.
        style={{
          paddingBottom: 'max(env(safe-area-inset-bottom, 0px), var(--qb-safe-bottom, 0px))',
        }}
      >
        {tabBar.mounted && (
          <div
            ref={tabBar.ref}
            className={cn(
              tabBarEntrance &&
                'animate-in fade-in fill-mode-backwards duration-[250ms] ease-[cubic-bezier(0,0,0.58,1)] motion-reduce:animate-none'
            )}
            style={
              tabBarEntrance
                ? { animationDelay: hiddenWhileExpandedRef.current ? '550ms' : '80ms' }
                : undefined
            }
          >
            <div className="flex flex-wrap">
              {tabsToShow.map((tab) => {
                const cfg = TAB_CONFIG.find((c) => c.tab === tab)
                if (!cfg) return null
                const Icon = cfg.icon
                const active = activeTab === tab
                return (
                  // The label stays foreground-coloured when active: `primary`
                  // is the workspace brand colour, and a light brand (yellow,
                  // lime) on the panel background fails text contrast. The
                  // icon carries the tint; aria-current carries the state.
                  <button
                    key={tab}
                    type="button"
                    onClick={() => onTabChange(tab)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex-1 flex flex-col items-center gap-0.5 py-2 transition-colors',
                      active
                        ? 'text-foreground'
                        : 'text-muted-foreground/60 hover:text-muted-foreground'
                    )}
                  >
                    <div className="relative">
                      <Icon className={cn('w-5 h-5', active && 'text-primary-ink')} />
                      {tab === 'changelog' && changelogUnread > 0 && (
                        <span
                          className="absolute -top-0.5 -end-1 size-2 rounded-full bg-primary ring-2 ring-background"
                          aria-label={intl.formatMessage(
                            {
                              id: 'widget.shell.tab.changelog.unread',
                              defaultMessage:
                                '{count, plural, one {# new update} other {# new updates}}',
                            },
                            { count: changelogUnread }
                          )}
                        />
                      )}
                      {tab === 'messages' && messengerUnread > 0 && (
                        <span
                          className="absolute -top-1 -end-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold leading-none text-primary-foreground"
                          aria-label={intl.formatMessage(
                            {
                              id: 'widget.shell.tab.messages.unread',
                              defaultMessage: '{count} unread',
                            },
                            { count: messengerUnread }
                          )}
                        >
                          {messengerUnread > 9 ? '9+' : messengerUnread}
                        </span>
                      )}
                      {tab === 'tickets' && ticketStageUnread > 0 && (
                        <span
                          className="absolute -top-1 -end-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold leading-none text-primary-foreground"
                          aria-label={intl.formatMessage(
                            {
                              id: 'widget.shell.tab.tickets.updated',
                              defaultMessage:
                                '{count, plural, one {# ticket updated} other {# tickets updated}}',
                            },
                            { count: ticketStageUnread }
                          )}
                        >
                          {ticketStageUnread > 9 ? '9+' : ticketStageUnread}
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-medium">
                      <FormattedMessage id={cfg.labelId} defaultMessage={cfg.defaultLabel} />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {showPoweredBy ? (
          <div className="border-t border-border/20 py-2 flex items-center justify-center">
            <a
              href={`https://quackback.io?utm_campaign=${encodeURIComponent(orgSlug || 'unknown')}&utm_content=widget&utm_medium=referral&utm_source=powered-by`}
              target="_blank"
              className="group inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-all"
            >
              <img
                src="/logo.png"
                alt=""
                width={11}
                height={11}
                className="opacity-60 group-hover:opacity-100 transition-opacity"
              />
              <span>
                <FormattedMessage
                  id="widget.shell.poweredBy"
                  defaultMessage="Powered by {brand}"
                  values={{ brand: <span className="font-medium">Quackback</span> }}
                />
              </span>
            </a>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function UserAvatarPopover({
  user,
}: {
  user: { name: string; email: string; avatarUrl: string | null }
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    function handleClick(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    // Escape closes just the menu: preventDefault tells the shell's Escape
    // handler the key was spent, so the panel stays open. The shell checks
    // that flag in a microtask, which a real key press runs right after its
    // capture listener, so this must claim the key earlier in the dispatch:
    // on window, in the capture phase.
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setOpen(false)
      buttonRef.current?.focus()
    }
    // Like any disclosure, the menu closes when focus lands on something
    // outside it, so a later Escape belongs to whatever holds focus. focusin
    // names the new element even where a blur has no relatedTarget (an editor).
    function handleFocusIn(e: FocusEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('focusin', handleFocusIn)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('focusin', handleFocusIn)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  return (
    <div className="relative" ref={popoverRef}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="flex h-8 w-8 items-center justify-center rounded-full hover:ring-2 hover:ring-primary/20 transition-all"
        aria-label={intl.formatMessage({
          id: 'widget.shell.aria.userMenu',
          defaultMessage: 'User menu',
        })}
      >
        <Avatar src={user.avatarUrl} name={user.name} className="size-8 text-xs" />
      </button>

      {open && (
        <div
          id={panelId}
          className="absolute end-0 top-full mt-1.5 z-50 w-56 rounded-lg border border-border bg-card shadow-lg"
        >
          <div className="px-3 py-3">
            <div className="flex items-center gap-2.5">
              <Avatar src={user.avatarUrl} name={user.name} className="size-9 text-sm" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground truncate">{user.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">{user.email}</p>
              </div>
            </div>
          </div>
          <div className="border-t border-border px-3 py-2.5">
            <UserStatsBar
              compact
              fetchStats={() => widgetGetUserStatsFn({ headers: getWidgetAuthHeaders() })}
            />
          </div>
        </div>
      )}
    </div>
  )
}
