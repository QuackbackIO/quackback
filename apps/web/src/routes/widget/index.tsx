import { CatchBoundary, createFileRoute, type ErrorComponentProps } from '@tanstack/react-router'
import { cn } from '@/lib/shared/utils'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { createWidgetEditorLoader } from '@/components/widget/widget-editor-view'
import { lazyWidgetView, WidgetViewLoadError } from '@/components/widget/lazy-widget-view'
import type { BoardPermission } from '@/lib/shared/types/boards'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { Suspense, useState, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { CheckCircleIcon } from '@heroicons/react/24/solid'
import { ArrowLeftIcon } from '@heroicons/react/24/outline'
import { WidgetVoteButton } from '@/components/widget/widget-vote-button'
import type { PostId } from '@quackback/ids'
import { WidgetShell } from '@/components/widget/widget-shell'
import {
  type WidgetTab,
  type WidgetView,
  resolveInitialTab,
  resolveInitialView,
  contentSurfaceCount,
  isExpandedView,
  visibleTabsForVisitor,
} from '@/components/widget/widget-nav'
import {
  autofocusesComposer,
  resolveOpenCommand,
  type WidgetComposeRequest,
} from '@/components/widget/widget-compose'
import { WidgetHome } from '@/components/widget/widget-home'
import { WidgetOverview } from '@/components/widget/widget-overview'
import { WidgetHeroBackdrop } from '@/components/widget/widget-hero-backdrop'
import type { ConversationId } from '@quackback/ids'
import { useWidgetAuth } from '@/components/widget/widget-auth-provider'
import { portalQueries } from '@/lib/client/queries/portal'
import { widgetChangelogListQuery } from '@/components/widget/widget-changelog-query'
import { widgetHelpCategoriesQuery } from '@/components/widget/widget-help-query'
import { widgetFetchBoardCapabilitiesFn } from '@/lib/server/functions/widget/posts'
import { getShowPoweredByFn } from '@/lib/server/functions/powered-by'
import { getWidgetPortalOriginFn } from '@/lib/server/functions/widget/portal-origin'
import { widgetPortalSessionReusedFn } from '@/lib/server/functions/widget/portal-session'
import { widgetListPublicArticlesFn } from '@/lib/server/functions/widget/help'
import { getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { sendToHost } from '@/lib/client/widget-bridge'
import {
  widgetQueryKeys,
  INITIAL_SESSION_VERSION,
  startingSessionVersion,
} from '@/lib/client/hooks/use-widget-vote'
import { frameHoldsPortalSession } from '@/lib/client/widget-frame'
import { DEFAULT_LOCALE } from '@/lib/shared/i18n'
import { getWidgetLocaleFn } from '@/lib/server/functions/locale'
import {
  CONVERSATION_PRESENCE_QUERY_KEY,
  useConversationPresence,
} from '@/components/widget/use-messenger-presence'
import { conversationAvailable } from '@/lib/shared/conversation/presence'
import { ConversationTeamHeader } from '@/components/shared/conversation/conversation-team-header'
import { resolveReplyTime } from '@/lib/shared/widget/reply-time'
import { resolveWidgetAssistant } from '@/lib/shared/widget/assistant-presence'
import { isStatusPagePublished } from '@/lib/shared/status-settings'
import { Avatar } from '@/components/ui/avatar'
import {
  WidgetArticleSkeleton,
  WidgetChangelogListSkeleton,
  WidgetConversationListSkeleton,
  WidgetHelpCategoryViewSkeleton,
  WidgetHelpViewSkeleton,
  WidgetMessengerViewSkeleton,
  WidgetPostDetailSkeleton,
  WidgetTicketListSkeleton,
} from '@/components/widget/widget-skeletons'
import { conversationSummaryKey } from '@/components/widget/use-messenger-summary'
import { useTicketStageBadge } from '@/components/widget/use-ticket-stage-badge'
import { useWarmLazyViews } from '@/components/widget/use-warm-lazy-views'
// Listen for the host's shown state from first load: the embed script sends
// it on ready, before any lazy view that reads it has loaded.
import '@/lib/client/hooks/use-host-shown'
// Listens for the host page's safe-area insets from first load.
import '@/lib/client/widget-host-safe-area'

// Secondary views load behind lazy() boundaries so the iframe's first paint
// only needs the shell + Home/feedback — the detail views carry the
// rich-text editor (tiptap) and the messenger carries the conversation thread.
// The shared import thunks below also feed an idle-time warm-up of the enabled
// tabs' views once the widget is shown (useWarmLazyViews), so by the time a
// visitor clicks a tab the chunk is already cached.
const loadEditorView = createWidgetEditorLoader()
const loadPostDetail = () => loadEditorView(() => import('@/components/widget/widget-post-detail'))
const loadChangelog = () => import('@/components/widget/widget-changelog')
const loadChangelogDetail = () => import('@/components/widget/widget-changelog-detail')
const loadHelp = () => import('@/components/widget/widget-help')
const loadHelpCategory = () => import('@/components/widget/widget-help-category')
const loadHelpDetail = () => import('@/components/widget/widget-help-detail')
const loadMessenger = () => loadEditorView(() => import('@/components/widget/widget-messenger'))
const loadMessagesView = () => import('@/components/widget/widget-messages')
const loadTicketsView = () => import('@/components/widget/widget-tickets')

// React.lazy keeps a failed import on the component. Give each widget its own
// handles so a retry can replace them without losing the requested destination.
function createLazyViews(previousFailure?: Error) {
  return {
    previousFailure,
    WidgetPostDetail: lazyWidgetView(() =>
      loadPostDetail().then((m) => ({ default: m.WidgetPostDetail }))
    ),
    WidgetChangelog: lazyWidgetView(() =>
      loadChangelog().then((m) => ({ default: m.WidgetChangelog }))
    ),
    WidgetChangelogDetail: lazyWidgetView(() =>
      loadChangelogDetail().then((m) => ({ default: m.WidgetChangelogDetail }))
    ),
    WidgetHelp: lazyWidgetView(() => loadHelp().then((m) => ({ default: m.WidgetHelp }))),
    WidgetHelpCategory: lazyWidgetView(() =>
      loadHelpCategory().then((m) => ({ default: m.WidgetHelpCategory }))
    ),
    WidgetHelpDetail: lazyWidgetView(() =>
      loadHelpDetail().then((m) => ({ default: m.WidgetHelpDetail }))
    ),
    WidgetMessenger: lazyWidgetView(() =>
      loadMessenger().then((m) => ({ default: m.WidgetMessenger }))
    ),
    WidgetMessages: lazyWidgetView(() =>
      loadMessagesView().then((m) => ({ default: m.WidgetMessages }))
    ),
    WidgetTickets: lazyWidgetView(() =>
      loadTicketsView().then((m) => ({ default: m.WidgetTickets }))
    ),
  }
}

/** The lazy views a visitor can reach from the enabled tabs. */
function lazyViewLoadersFor(tabs: {
  feedback?: boolean
  changelog?: boolean
  help?: boolean
  messages?: boolean
  tickets?: boolean
}): (() => Promise<unknown>)[] {
  const loaders: (() => Promise<unknown>)[] = []
  if (tabs.feedback) loaders.push(loadPostDetail)
  if (tabs.changelog) loaders.push(loadChangelog, loadChangelogDetail)
  if (tabs.help) loaders.push(loadHelp, loadHelpCategory, loadHelpDetail)
  if (tabs.messages) loaders.push(loadMessagesView)
  if (tabs.tickets) loaders.push(loadTicketsView)
  if (tabs.messages || tabs.tickets) loaders.push(loadMessenger)
  return loaders
}

const searchSchema = z.object({
  board: z.string().optional(),
  // `?c=<conversationId>` opens the widget straight to Messenger — used by the
  // deep link in agent-reply emails. Navigation only; carries no capability.
  c: z.string().optional(),
})

export const Route = createFileRoute('/widget/')({
  validateSearch: searchSchema,
  loader: async ({ context, location }) => {
    const { queryClient, settings, session } = context
    const search = location.search as z.infer<typeof searchSchema>
    const feedbackProductEnabled = settings?.featureFlags?.feedback ?? true
    const changelogProductEnabled = settings?.featureFlags?.changelog ?? true

    // Support Inbox flag + Messages tab on. Messenger is on whenever the
    // module is; the tab is the widget surface. Hoisted so we only compute
    // presence when Messenger shows.
    const messengerTabEnabled =
      ((settings?.featureFlags as { supportInbox?: boolean } | undefined)?.supportInbox ?? false) &&
      (settings?.publicWidgetConfig?.tabs?.messenger ?? false)

    const helpTabEnabled =
      ((settings?.featureFlags as { helpCenter?: boolean } | undefined)?.helpCenter ?? false) &&
      (settings?.publicWidgetConfig?.tabs?.help ?? false)
    const changelogTabEnabled =
      changelogProductEnabled && (settings?.publicWidgetConfig?.tabs?.changelog ?? false)

    // The visitor's portal session counts here only when the frame holds it
    // (an embedding page on the instance's own origin). Otherwise the frame is
    // anonymous and the seed is too. On the server the document request
    // decides, and the call also serves the rest of the request as anonymous
    // so the reads below never act as the cookie session; it settles before
    // any of them starts. In the browser (a re-run) the frame already knows
    // whether it adopted the session, and its calls then carry no cookies.
    const portalSessionReused =
      typeof window === 'undefined'
        ? await widgetPortalSessionReusedFn()
        : frameHoldsPortalSession()
    const viewerId = portalSessionReused ? session?.user?.id : undefined

    // Every branch below is independent, so the whole SSR seed runs as ONE
    // parallel batch — document TTFB is the slowest branch, not the sum.
    //
    // SSR-complete Home: seed everything its sections read so the first paint
    // never pops content in after render. All of these are public/workspace-global
    // except the conversation summary, which is correct for cookie-authed
    // visitors here; Bearer-token visitors refetch it client-side on mount.
    const emptyPortalData = {
      boards: [],
      posts: { items: [], hasMore: false },
      statuses: [],
      votedPostIds: [],
      boardPermissions: {} as Record<string, BoardPermission>,
    }
    let topArticles: { slug: string; title: string }[] = []
    // Teammate-avatar cluster for the Home header. Workspace-global and public-safe
    // (name + image only), so the anonymous SSR baseline is correct for everyone.
    let team: { name: string; avatarUrl: string | null }[] = []
    let showPoweredBy = true
    // Whether the AI agent answers visitors right now: the server's verdict,
    // carried on the conversation read. A failed read fronts the team.
    let assistantLive = false
    // The language the widget shows, resolved once for the seeds that read in it.
    const widgetLocale =
      changelogTabEnabled || helpTabEnabled
        ? getWidgetLocaleFn({
            data: { explicitLocale: (location.search as { locale?: string }).locale },
          })
        : null
    const [portalData, portalOrigin] = await Promise.all([
      feedbackProductEnabled
        ? queryClient.ensureQueryData(
            portalQueries.portalData({
              boardSlug: search.board,
              sort: 'top',
              userId: viewerId,
            })
          )
        : Promise.resolve(emptyPortalData),
      getWidgetPortalOriginFn(),
      // Presence is workspace-global (not visitor-specific), so the anonymous SSR
      // baseline value is exactly correct for every visitor — seed the shared
      // presence query so the Messenger online/offline strip paints right
      // immediately instead of flashing "away" until the first client poll.
      // The seed is dehydrated to the client just like the votedPosts seed
      // below. Skipped when Messenger isn't shown. A presence read failure must
      // never break the whole widget load — leave the seed empty and let the
      // client query fetch presence on mount. Call the server fn (not an
      // unwrapped helper): its handler — and the database-reaching presence
      // import inside it — is stripped from the client bundle.
      messengerTabEnabled
        ? import('@/lib/server/functions/widget/conversation')
            .then(({ widgetGetConversationPresenceFn }) => widgetGetConversationPresenceFn())
            .then((presence) => {
              queryClient.setQueryData(CONVERSATION_PRESENCE_QUERY_KEY, presence)
            })
            .catch(() => {})
        : Promise.resolve(),
      // Never break the widget load over the decorative header avatar cluster.
      (settings?.publicWidgetConfig?.home?.showTeamAvatars ?? true)
        ? import('@/lib/server/functions/widget/conversation')
            .then(({ widgetGetTeamAvatarsFn }) => widgetGetTeamAvatarsFn())
            .then((avatars) => {
              team = avatars
            })
            .catch(() => {})
        : Promise.resolve(),
      // Seeded in the language the widget will show, which the layout's
      // loader resolves the same way.
      changelogTabEnabled && widgetLocale
        ? widgetLocale
            .then(({ locale }) =>
              queryClient.ensureInfiniteQueryData(
                widgetChangelogListQuery(INITIAL_SESSION_VERSION, locale)
              )
            )
            .catch(() => {})
        : Promise.resolve(),
      helpTabEnabled
        ? queryClient
            .ensureQueryData(widgetHelpCategoriesQuery(INITIAL_SESSION_VERSION, DEFAULT_LOCALE))
            .catch(() => {})
        : Promise.resolve(),
      helpTabEnabled && widgetLocale
        ? widgetLocale
            .then(({ locale }) => widgetListPublicArticlesFn({ data: { limit: 4, locale } }))
            .then((res) => {
              topArticles = res.items.map((a) => ({ slug: a.slug, title: a.title }))
            })
            .catch(() => {})
        : Promise.resolve(),
      messengerTabEnabled
        ? import('@/lib/server/functions/widget/conversation')
            .then(({ widgetGetMyConversationFn }) => widgetGetMyConversationFn())
            .then((res) => {
              assistantLive = res.assistant != null
              queryClient.setQueryData(conversationSummaryKey(INITIAL_SESSION_VERSION), {
                conversation: res.conversation ?? null,
                teamName: res.teamName,
              })
            })
            .catch(() => {})
        : Promise.resolve(),
      // Independent of every branch above, so it runs in the same batch
      // rather than adding its own round trip after it.
      getShowPoweredByFn().then((value) => {
        showPoweredBy = value
      }),
    ])

    queryClient.setQueryData(
      // Under the version the widget starts on with this session, so the
      // first render reads the seed instead of refetching it.
      widgetQueryKeys.votedPosts.bySession(startingSessionVersion(portalSessionReused)),
      new Set(portalSessionReused ? portalData.votedPostIds : [])
    )

    return {
      posts: portalData.posts.items.map((p) => ({
        id: p.id,
        title: p.title,
        voteCount: p.voteCount,
        statusId: p.statusId,
        commentCount: p.commentCount,
        board: p.board,
      })),
      postsHasMore: portalData.posts.hasMore,
      statuses: portalData.statuses.map((s) => ({
        id: s.id as string,
        name: s.name,
        color: s.color,
      })),
      // fetchPortalData already filtered boards through boardViewFilter
      // against the request actor (including widget-supplied segments via
      // the signed identity token). Re-filtering by audience.kind here
      // would silently drop authenticated/segment boards that the actor
      // is legitimately allowed to see.
      boards: portalData.boards.map((b) => ({
        id: b.id as string,
        name: b.name,
        slug: b.slug,
        // The fields the composer asks for on this board (same as the live
        // capabilities list), sent only when the board declares some.
        ...(b.settings.customFields?.length ? { customFields: b.settings.customFields } : {}),
      })),
      orgSlug: settings?.slug ?? '',
      // Per-board submit/vote capability for the request actor, server-computed
      // (boardCapabilitiesForActor composes each board's access tier with the
      // workspace anonymous switch). The widget gates its submit/vote CTAs per
      // board off this map instead of a workspace-wide flag, so it never
      // advertises an action the board's tier rejects (#191). Keyed by board id.
      boardPermissions: portalData.boardPermissions,
      tabs: {
        feedback: feedbackProductEnabled && (settings?.publicWidgetConfig?.tabs?.feedback ?? true),
        changelog: changelogTabEnabled,
        help: helpTabEnabled,
        // The persisted config names the messenger surface `messenger`; the
        // widget speaks `messages`. Tickets is its own stored tab (hidden in
        // the bar when this visitor has none).
        messages: messengerTabEnabled,
        tickets: settings?.publicWidgetConfig?.tabs?.tickets ?? false,
        // Admin opt-out for the aggregated Home tab (defaults to shown).
        home: settings?.publicWidgetConfig?.tabs?.home ?? true,
      },
      // Card above the closed launcher for unread changelog entries.
      announceUpdates:
        changelogTabEnabled &&
        (settings?.publicWidgetConfig?.changelog?.announceOnLauncher ?? false),
      // How an unread reply shows above the closed launcher, and the tab title.
      replyAlerts: settings?.publicWidgetConfig?.messenger?.replyAlerts ?? 'preview',
      titleAlerts: settings?.publicWidgetConfig?.messenger?.titleAlerts === true,
      // Home surface customisation (greeting, hero style, quick-link cards).
      home: settings?.publicWidgetConfig?.home ?? null,
      // Workspace logo for the Home header (branding config).
      logoUrl: settings?.brandingData?.logoUrl ?? null,
      // Top help articles for the Home search card (public; SSR'd).
      topArticles,
      // Team label for widget surfaces (changelog header, messages fallback):
      // the configured messenger team name, else the workspace name.
      teamName: settings?.publicWidgetConfig?.messenger?.teamName || settings?.name || null,
      // How quickly the team usually replies (the messenger header's away line).
      replyTime: resolveReplyTime(settings?.publicWidgetConfig?.messenger?.replyTime),
      // Teammate avatars for the Home header cluster (empty when disabled).
      team,
      // AI-assistant display identity — fronts unassigned conversations in the
      // Messages list and the Home messages card. Null unless the agent
      // answers right now (off, paused, no AI set up, not on the plan, or out
      // of allowance): the team fronts conversations then.
      assistant: resolveWidgetAssistant(
        messengerTabEnabled && assistantLive,
        settings?.publicWidgetConfig?.messenger?.assistant
      ),
      defaultBoard: settings?.publicWidgetConfig?.defaultBoard,
      portalAccess: {
        isPrivate: settings?.publicPortalConfig?.portalAccess?.isPrivate ?? false,
        widgetSignIn: settings?.publicPortalConfig?.portalAccess?.widgetSignIn ?? false,
      },
      // Whether the visitor can START a conversation (the messenger proper).
      // False when the Messages tab is off — tickets-only workspaces hide
      // the chat-start affordances (agents/email initiate).
      messengerEnabled: messengerTabEnabled,
      // The portal's own origin (BASE_URL env), resolved server-side so the
      // widget handoff URL always points at the portal host — not at the widget
      // iframe origin, which may differ in self-hosted deployments.
      portalOrigin,
      showPoweredBy,
      // Whether Home asks for the status banner at all. The read applies the
      // page's own gates and the banner setting for the visitor; this only
      // skips it where there is no status page or the banner is off.
      statusBannerOn:
        isStatusPagePublished(settings?.featureFlags, settings?.statusConfig) &&
        settings?.statusConfig?.messengerBanner !== 'off',
    }
  },
  component: WidgetRoute,
})

function WidgetRoute() {
  const { tabs } = Route.useLoaderData()
  if (contentSurfaceCount(tabs) === 0) return null
  return <WidgetPage />
}

interface SuccessPost {
  id: string
  title: string
  voteCount: number
  statusId: string | null
  board: { id: string; name: string; slug: string }
  /** Held for review: only its author sees it until the team approves it. */
  pendingReview?: boolean
}

interface SelectedHelpCategory {
  id: string
  name: string
  icon: string | null
  /** The collection this one was opened from; back returns there. */
  parent?: SelectedHelpCategory | null
}

/**
 * The view entrance, in CSS (tw-animate-css `animate-in`) so the embeddable
 * widget ships no animation library: 220 ms on the widget's push curve, from
 * transparent and offset (the slide class sets the direction and distance).
 */
const VIEW_ENTRANCE =
  'animate-in fade-in duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none'

/**
 * Entry transition for a widget view. Root views (tab switches) rise and fade
 * in place; pushed views (details, the messenger thread) slide in from the
 * side like a navigation push. Entry-only by design: exits are instant, so the
 * keep-mounted feedback view and back-navigation stay snappy, matching the
 * feel of polished in-product messengers. Honors prefers-reduced-motion.
 *
 * Every view here is a lazy() component, so each transition carries its own
 * Suspense boundary. The fallback is the SAME skeleton the view itself shows
 * while its data loads, so a cold-cache tab click paints one continuous
 * placeholder from chunk fetch through data fetch — no spinner → skeleton →
 * content hop. The idle-time prefetch makes the chunk phase a rare sight.
 *
 * `focusOnMount` moves keyboard/screen-reader focus into the new view. Push
 * navigations and back navigations both leave focus on an element that has
 * just unmounted (the tapped row, the back chevron), which would otherwise
 * drop it to <body>. Tab-bar switches keep focus on the tab.
 */
function ViewTransition({
  id,
  kind,
  fallback,
  focusOnMount = false,
  children,
}: {
  id: string
  kind: 'root' | 'push'
  fallback: ReactNode
  focusOnMount?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focusOnMount) ref.current?.focus({ preventScroll: true })
    // Mount-only by design: refocusing on every prop change would yank focus
    // out of whatever the visitor moved to inside the view.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div
      key={id}
      ref={ref}
      tabIndex={-1}
      className={cn(
        VIEW_ENTRANCE,
        kind === 'push' ? 'slide-in-from-right-[28px]' : 'slide-in-from-bottom-[10px]',
        'h-full outline-none'
      )}
    >
      <Suspense fallback={fallback}>{children}</Suspense>
    </div>
  )
}

function WidgetPage() {
  const [views, setViews] = useState(() => createLazyViews())
  // CatchBoundary renders this as a component. Keep it stable so that a new
  // open command from the host doesn't replace the focused retry button.
  const ViewError = useCallback(
    ({ error }: ErrorComponentProps) => {
      if (!(error instanceof WidgetViewLoadError)) throw error
      // WebKit can replay the very same rejection for a failed dependency
      // without fetching it again. Only a new document can recover in that case.
      const reset =
        error.failure === views.previousFailure
          ? undefined
          : () => setViews(createLazyViews(error.failure))
      return <DefaultErrorPage error={error} reset={reset} />
    },
    [views.previousFailure]
  )
  const {
    WidgetPostDetail,
    WidgetChangelog,
    WidgetChangelogDetail,
    WidgetHelp,
    WidgetHelpCategory,
    WidgetHelpDetail,
    WidgetMessenger,
    WidgetMessages,
    WidgetTickets,
  } = views
  const {
    posts,
    postsHasMore,
    statuses,
    boards,
    orgSlug,
    boardPermissions,
    tabs,
    announceUpdates,
    replyAlerts,
    titleAlerts,
    defaultBoard,
    portalAccess,
    portalOrigin,
    home,
    logoUrl,
    topArticles,
    teamName,
    replyTime,
    assistant,
    team,
    messengerEnabled,
    showPoweredBy,
    statusBannerOn,
  } = Route.useLoaderData()
  const { board: initialBoardSlug } = Route.useSearch()
  const { ensureSession, sessionVersion } = useWidgetAuth()

  // The loader seeds boardPermissions for the anonymous SSR baseline (no Bearer
  // at loader time). Refetch it for the REAL actor with the widget's Bearer
  // token, re-keyed on sessionVersion so it updates after identify — then the
  // feed gates votes/submission per the actual actor instead of OR-ing in a
  // blanket isIdentified (which advertised CTAs on segments/team boards the
  // actor cannot act on). Seeded with the loader map so SSR + first paint match.
  const { data: liveCapabilities } = useQuery({
    queryKey: ['widget', 'boardCapabilities', sessionVersion],
    queryFn: () => widgetFetchBoardCapabilitiesFn({ headers: getWidgetAuthHeaders() }),
    // Seed ONLY the initial (anonymous, SSR) key from the loader. initialData
    // stamps an entry fresh as of now, so seeding it on every key would also
    // mark the post-identify key fresh and suppress the Bearer refetch within
    // staleTime — leaving an identified viewer stuck on the anonymous baseline.
    // After identify the key changes, carries no initialData, and refetches
    // with the Bearer. Do not keepPreviousData — logout/switch would otherwise
    // show the prior visitor's members-only boards until the new fetch lands.
    // Missing data falls back to the anonymous SSR `boards` list.
    initialData:
      sessionVersion === INITIAL_SESSION_VERSION
        ? { permissions: boardPermissions, boards }
        : undefined,
    staleTime: 30 * 1000,
    enabled: !!tabs.feedback,
  })
  const livePermissions = liveCapabilities?.permissions
  const liveBoards = liveCapabilities?.boards ?? boards

  const { c: resumeConversationId } = Route.useSearch()
  const { hasTickets } = useTicketStageBadge(!!tabs.tickets)
  const threadTab: WidgetTab | null = tabs.messages ? 'messages' : tabs.tickets ? 'tickets' : null
  const initialTab = resolveInitialTab(tabs)
  // A `?c=` deep link opens the thread. Messages is preferred; Tickets still
  // owns the thread when Messages is off so email-first links keep working.
  const [view, setView] = useState<WidgetView>(
    resumeConversationId && threadTab ? 'messenger' : resolveInitialView(tabs)
  )
  // The feedback view's entrance plays each time it is shown again, never on
  // the first paint: false while it has been visible since mount.
  const [feedbackEntrance, setFeedbackEntrance] = useState(view !== 'feedback')
  if (view !== 'feedback' && !feedbackEntrance) setFeedbackEntrance(true)
  const [activeTab, setActiveTab] = useState<WidgetTab>(
    resumeConversationId && threadTab ? threadTab : initialTab
  )
  // Which thread the messenger view opens: an id, 'new', or null (active/default).
  // Seeded from the ?c= deep link so it opens that exact thread.
  const [conversationTarget, setConversationTarget] = useState<ConversationId | 'new' | null>(
    resumeConversationId ? (resumeConversationId as ConversationId) : null
  )
  // Whether a reply can reach this visitor by email, as the open thread
  // reports it. The header's away badge promises email only then.
  const [canReplyByEmail, setCanReplyByEmail] = useState(false)
  // A host's `open({ view: 'chat', body })`, or an open on one conversation
  // that puts the cursor in that thread's composer. The nonce remounts the
  // messenger so a draft or focus sent while it is already open still lands.
  const [messengerDraft, setMessengerDraft] = useState<{
    nonce: number
    body?: string
    focusConversationId?: string
  } | null>(null)
  // A focus asked for by an open on one conversation is used once: leaving
  // the thread drops it, so a later open from the list does not focus.
  useEffect(() => {
    if (view === 'messenger') return
    setMessengerDraft((prev) =>
      prev?.focusConversationId ? { ...prev, focusConversationId: undefined } : prev
    )
  }, [view])
  // Manual size preference: the header's expand/collapse button flips this,
  // and it is STICKY — collapsing turns auto-expansion off for every later
  // item view until the visitor expands again. Persisted per browser.
  const [autoExpand, setAutoExpand] = useState(true)
  useEffect(() => {
    try {
      setAutoExpand(window.localStorage.getItem('quackback:auto-expand') !== 'off')
    } catch {
      /* storage unavailable — keep the default */
    }
  }, [])
  const toggleExpand = useCallback(() => {
    setAutoExpand((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem('quackback:auto-expand', next ? 'on' : 'off')
      } catch {
        /* best-effort persistence */
      }
      return next
    })
  }, [])
  // Host viewport class, reported by the SDK (quackback:mobile). On mobile the
  // panel is always full-screen, so the manual size control is meaningless.
  const [hostIsMobile, setHostIsMobile] = useState(false)

  // Warm the enabled tabs' lazy view chunks once the widget is shown, so tab
  // clicks resolve from cache instead of hitting the network.
  // Defer the Tickets list until it has a destination for this visitor.
  const warmLoaders = useMemo(() => {
    const loaders = lazyViewLoadersFor(tabs)
    return hasTickets ? loaders : loaders.filter((load) => load !== loadTicketsView)
  }, [tabs, hasTickets])
  useWarmLazyViews(warmLoaders)

  // Where a cross-navigation came from (e.g. Home's "Search for help" jumping
  // to the Help tab). While set, even a ROOT view shows a back chevron that
  // returns here. Cleared by any tab-bar click — tabs never show a back arrow.
  const [backTarget, setBackTarget] = useState<{ tab: WidgetTab; view: WidgetView } | null>(null)

  // How the current view was reached. Tab-bar landings keep focus on the tab
  // button; every other navigation ('move': push, back, cross-jump) unmounts
  // the element that had focus, so the incoming view takes it instead.
  const lastNavRef = useRef<'tab' | 'move'>('tab')
  const focusIncoming = lastNavRef.current === 'move'

  const [successPost, setSuccessPost] = useState<SuccessPost | null>(null)
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null)
  const [selectedChangelogId, setSelectedChangelogId] = useState<string | null>(null)
  const [selectedHelpSlug, setSelectedHelpSlug] = useState<string | null>(null)
  // Articles left through a link inside an article; back returns through them.
  const [helpTrail, setHelpTrail] = useState<string[]>([])
  // Help search lives here (not in the view) so it survives the article
  // round-trip: back from a result lands on the same results, not the
  // collection list.
  const [helpSearch, setHelpSearch] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<SelectedHelpCategory | null>(null)
  const [composeRequest, setComposeRequest] = useState<WidgetComposeRequest | null>(null)
  const composeNonceRef = useRef(0)
  const [collapseRequest, setCollapseRequest] = useState(0)
  const [createdPosts, setCreatedPosts] = useState<typeof posts>([])

  const allPosts = useMemo(() => {
    const createdIds = new Set(createdPosts.map((p) => p.id))
    return [...createdPosts, ...posts.filter((p) => !createdIds.has(p.id))]
  }, [posts, createdPosts])

  // Set when the messenger was opened from an article's "Still stuck?" ramp:
  // back then resumes the read instead of landing on the Messages list. Kept
  // apart from `backTarget`, which still holds where the *article* came from
  // (e.g. a Home card), so that chevron survives the detour.
  const messengerReturnRef = useRef<'help-detail' | null>(null)
  const openMessenger = useCallback(
    (
      target?: ConversationId | 'new',
      from: WidgetTab = 'messages',
      opts?: { returnTo?: 'help-detail' }
    ) => {
      lastNavRef.current = 'move'
      messengerReturnRef.current = opts?.returnTo ?? null
      setConversationTarget(target ?? null)
      setActiveTab(from === 'tickets' ? 'tickets' : 'messages')
      setView('messenger')
    },
    []
  )

  // Once this visitor's tickets are KNOWN to be none (or to have vanished),
  // leave a tab that is no longer in the bar — the empty Tickets view, or Home
  // when hiding Tickets drops the workspace to a single surface. Never acts on
  // the pending state: while identity or the list is still loading, the bar
  // withholds only the Tickets slot (see visibleTabsForVisitor), and moving off
  // the `resolveInitialTab` landing on that provisional shape would strand a
  // ticket-holding visitor on the fallback tab after the answer arrives.
  useEffect(() => {
    if (hasTickets === null) return
    if (view === 'messenger') return
    const shown = visibleTabsForVisitor(tabs, hasTickets)
    if (shown.length === 0) return
    if (shown.includes(activeTab)) return
    const next = shown[0]
    lastNavRef.current = 'tab'
    setActiveTab(next)
    setView(next === 'home' ? 'overview' : next)
  }, [tabs, hasTickets, activeTab, view])

  // Long-form content reads better wide: ask the host SDK to grow the panel
  // while an article or changelog entry is open, and shrink it back after.
  const panelExpanded = isExpandedView(view) && autoExpand
  useEffect(() => {
    // The tab bar fades out concurrently as the panel grows; on the way back
    // the panel shrinks first and the bar fades in once it has settled (the
    // shell delays its reveal).
    sendToHost({ type: 'quackback:expand', expanded: panelExpanded })
  }, [panelExpanded])

  // Listen for quackback:open messages from the SDK
  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.source !== window.parent) return
      const msg = event.data
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'quackback:mobile') {
        setHostIsMobile(!!msg.data)
        return
      }
      if (msg.type !== 'quackback:open') return

      const opts = (msg.data ?? {}) as {
        view?: string
        title?: string
        body?: string
        board?: string
        query?: string
        entryId?: string
        postId?: string
        articleId?: string
        conversationId?: string
      }
      const command = resolveOpenCommand(opts, tabs)
      if (!command) return

      // SDK-driven opens are tab-level landings: no back-chevron origin.
      setBackTarget(null)
      lastNavRef.current = 'tab'
      switch (command.type) {
        case 'new-post':
          composeNonceRef.current += 1
          setComposeRequest({
            nonce: composeNonceRef.current,
            title: command.title,
            body: command.body,
            boardSlug: command.boardSlug,
          })
          setSelectedPostId(null)
          setActiveTab('feedback')
          setView('feedback')
          break
        case 'feedback':
          composeNonceRef.current += 1
          setCollapseRequest(composeNonceRef.current)
          setSelectedPostId(null)
          setActiveTab('feedback')
          setView('feedback')
          break
        case 'post':
          setActiveTab('feedback')
          setSelectedPostId(command.postId)
          setView('post-detail')
          break
        case 'article':
          // Same as postId: store the ref and let the detail view fetch it
          // with Bearer + sessionVersion. TypeIDs (`article_` / `kb_article_`)
          // and slugs both resolve server-side; no client hop.
          setSelectedCategory(null)
          setHelpSearch('')
          setHelpTrail([])
          setSelectedHelpSlug(command.articleId)
          setActiveTab('help')
          setView('help-detail')
          break
        case 'changelog':
          setActiveTab('changelog')
          if (command.entryId) {
            setSelectedChangelogId(command.entryId)
            setView('changelog-detail')
          } else {
            setSelectedChangelogId(null)
            setView('changelog')
          }
          break
        case 'help':
          setHelpTrail([])
          setSelectedHelpSlug(null)
          setSelectedCategory(null)
          setHelpSearch(command.query ?? '')
          setActiveTab('help')
          setView('help')
          break
        case 'messenger':
          if (command.body || command.conversationId) {
            const { body, conversationId } = command
            setMessengerDraft((prev) => ({
              nonce: (prev?.nonce ?? 0) + 1,
              body,
              focusConversationId: conversationId,
            }))
          }
          openMessenger(
            command.conversationId as ConversationId | undefined,
            command.from ?? 'messages'
          )
          break
        case 'tickets':
          setActiveTab('tickets')
          setView('tickets')
          break
        case 'messages':
          setActiveTab('messages')
          setView('messages')
          break
        case 'home':
          setActiveTab('home')
          setView('overview')
          break
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [tabs, openMessenger])

  const handlePostCreated = useCallback((post: SuccessPost) => {
    lastNavRef.current = 'move'
    setCreatedPosts((prev) => [
      {
        id: post.id as (typeof prev)[number]['id'],
        title: post.title,
        voteCount: post.voteCount,
        statusId: post.statusId as (typeof prev)[number]['statusId'],
        commentCount: 0,
        board: post.board as (typeof prev)[number]['board'],
      },
      ...prev,
    ])
    setSuccessPost(post)
    setView('success')
  }, [])

  const handlePostSelect = useCallback((postId: string) => {
    lastNavRef.current = 'move'
    setSelectedPostId(postId)
    setView('post-detail')
  }, [])

  const handleBack = useCallback(() => {
    lastNavRef.current = 'move'
    if (view === 'changelog-detail') {
      setSelectedChangelogId(null)
      setView('changelog')
      return
    }
    if (view === 'help-detail') {
      if (helpTrail.length > 0) {
        setSelectedHelpSlug(helpTrail[helpTrail.length - 1])
        setHelpTrail(helpTrail.slice(0, -1))
        return
      }
      setSelectedHelpSlug(null)
      if (selectedCategory) {
        setView('help-category')
      } else {
        setView('help')
      }
      return
    }
    if (view === 'help-category') {
      // A subcategory opened from its parent returns to that parent.
      if (selectedCategory?.parent) {
        setSelectedCategory(selectedCategory.parent)
        return
      }
      setSelectedCategory(null)
      setView('help')
      return
    }
    if (view === 'messenger') {
      // Opened from an article's "Still stuck?" ramp: back resumes the read.
      // `backTarget` is left alone — it still points at the article's origin.
      if (messengerReturnRef.current === 'help-detail' && selectedHelpSlug) {
        messengerReturnRef.current = null
        setActiveTab('help')
        setView('help-detail')
        return
      }
      // Otherwise return to the list we opened from (Messages or Tickets).
      setView(activeTab === 'tickets' ? 'tickets' : 'messages')
      return
    }
    // Root views only show a back arrow after a cross-navigation (e.g. a Home
    // card jumped here); back returns to that origin and consumes it.
    if (
      backTarget &&
      (view === 'overview' ||
        view === 'messages' ||
        view === 'tickets' ||
        view === 'feedback' ||
        view === 'help' ||
        view === 'changelog')
    ) {
      setActiveTab(backTarget.tab)
      setView(backTarget.view)
      setBackTarget(null)
      return
    }
    setSelectedPostId(null)
    setView('feedback')
  }, [view, selectedCategory, selectedHelpSlug, helpTrail, backTarget, activeTab])

  const navigateToTab = useCallback((tab: WidgetTab) => {
    setActiveTab(tab)
    if (tab === 'home') {
      setView('overview')
    } else if (tab === 'messages') {
      setConversationTarget(null)
      setView('messages')
    } else if (tab === 'tickets') {
      setView('tickets')
    } else if (tab === 'feedback') {
      setSelectedPostId(null)
      setView('feedback')
    } else if (tab === 'changelog') {
      setSelectedChangelogId(null)
      setView('changelog')
    } else {
      // 'help' — the knowledge-base articles surface. A tab landing is a
      // fresh start; only back navigations keep the query.
      setHelpTrail([])
      setSelectedHelpSlug(null)
      setSelectedCategory(null)
      setHelpSearch('')
      setView('help')
    }
  }, [])

  // Tab-bar navigation: tabs are peers, so landing on one never shows a back
  // arrow — any pending cross-navigation origin is dropped.
  const handleTabChange = useCallback(
    (tab: WidgetTab) => {
      lastNavRef.current = 'tab'
      setBackTarget(null)
      navigateToTab(tab)
    },
    [navigateToTab]
  )

  // Cross-navigation (e.g. a Home card jumping to another surface): remember
  // the origin so the destination shows a back chevron returning here.
  const crossNavigate = useCallback(
    (tab: WidgetTab) => {
      lastNavRef.current = 'move'
      setBackTarget({ tab: activeTab, view })
      navigateToTab(tab)
    },
    [activeTab, view, navigateToTab]
  )

  const handleChangelogEntrySelect = useCallback((entryId: string) => {
    lastNavRef.current = 'move'
    setSelectedChangelogId(entryId)
    setView('changelog-detail')
  }, [])

  const handleHelpArticleSelect = useCallback((articleSlug: string) => {
    lastNavRef.current = 'move'
    setHelpTrail([])
    setSelectedHelpSlug(articleSlug)
    setView('help-detail')
  }, [])

  const handleHelpArticleLink = useCallback(
    (articleSlug: string) => {
      if (!selectedHelpSlug || articleSlug === selectedHelpSlug) return
      lastNavRef.current = 'move'
      setHelpTrail((trail) => [...trail, selectedHelpSlug])
      setSelectedHelpSlug(articleSlug)
    },
    [selectedHelpSlug]
  )

  const handleHelpCategorySelect = useCallback(
    (categoryId: string, categoryName: string, categoryIcon: string | null) => {
      lastNavRef.current = 'move'
      setSelectedCategory({ id: categoryId, name: categoryName, icon: categoryIcon })
      setView('help-category')
    },
    []
  )

  const handleHelpSubcategorySelect = useCallback(
    (categoryId: string, categoryName: string, categoryIcon: string | null) => {
      lastNavRef.current = 'move'
      setSelectedCategory((parent) => ({
        id: categoryId,
        name: categoryName,
        icon: categoryIcon,
        parent,
      }))
      setView('help-category')
    },
    []
  )

  const handleHelpCategoryArticleSelect = useCallback((articleSlug: string) => {
    lastNavRef.current = 'move'
    setHelpTrail([])
    setSelectedHelpSlug(articleSlug)
    setView('help-detail')
  }, [])

  const handleHelpCategoryUnavailable = useCallback(() => {
    lastNavRef.current = 'move'
    setSelectedCategory(null)
    setView('help')
  }, [])

  // The feedback view stays mounted (form state survives a detail round-trip),
  // so it can't take focus via ViewTransition's mount hook; do it when it
  // becomes visible again after a back/cross navigation.
  const feedbackViewRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (view === 'feedback' && lastNavRef.current === 'move') {
      feedbackViewRef.current?.focus({ preventScroll: true })
    }
  }, [view])

  // Detail views always get a back arrow; root views only when a
  // cross-navigation origin is pending (tab-bar landings never show one).
  const isRootView =
    view === 'overview' ||
    view === 'feedback' ||
    view === 'changelog' ||
    view === 'help' ||
    view === 'messages' ||
    view === 'tickets'
  const shellOnBack = !isRootView || backTarget ? handleBack : undefined

  // Messenger thread header lives in the SHELL's top bar (single header row):
  // the assistant identity when enabled — always available, no presence — or
  // the team (faces, name, live status line) for assistant-less workspaces.
  const presence = useConversationPresence(messengerEnabled && !assistant)
  const messengerHeader =
    view === 'messenger' ? (
      assistant ? (
        <div className="flex min-w-0 items-center gap-2.5 ps-1">
          <Avatar src={assistant.avatarUrl} name={assistant.name} className="size-8 text-xs" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold leading-tight text-foreground">
              {assistant.name}
            </p>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              <FormattedMessage
                id="widget.messenger.assistant.teamAlso"
                defaultMessage="The team can also help"
              />
            </p>
          </div>
        </div>
      ) : (
        <ConversationTeamHeader
          className="ps-1"
          team={team}
          teamName={teamName}
          available={conversationAvailable(presence.agentsOnline, presence.withinOfficeHours)}
          replyTime={replyTime}
          canReplyByEmail={canReplyByEmail}
          // When office hours are configured, the header tells the visitor up
          // front when the team is back; the thread body only says so once
          // they have typed.
          nextOpenAt={presence.nextOpenAt}
        />
      )
    ) : undefined

  const shell = (
    <WidgetShell
      orgSlug={orgSlug}
      activeTab={activeTab}
      onTabChange={handleTabChange}
      onBack={shellOnBack}
      enabledTabs={tabs}
      announceUpdates={announceUpdates}
      replyAlerts={replyAlerts}
      titleAlerts={titleAlerts}
      portalAccess={portalAccess}
      portalOrigin={portalOrigin}
      showPoweredBy={showPoweredBy}
      logoUrl={(home?.showLogo ?? true) ? logoUrl : null}
      headerContent={messengerHeader}
      // The hero backdrop belongs to Home only; detail views keep a plain panel.
      backdrop={view === 'overview' ? <WidgetHeroBackdrop home={home} /> : undefined}
      // Immersive views: the conversation thread and single-item reading views
      // (post/article/changelog) drop the tab bar; the back chevron handles exit.
      hideTabBar={view === 'messenger' || isExpandedView(view)}
      panelExpanded={panelExpanded}
      expandControl={
        isExpandedView(view) && !hostIsMobile
          ? { expanded: panelExpanded, onToggle: toggleExpand }
          : undefined
      }
    >
      {view === 'overview' && (
        // Overview is statically imported (SSR-complete Home) — never suspends.
        <ViewTransition id="overview" kind="root" focusOnMount={focusIncoming} fallback={null}>
          <WidgetOverview
            tabs={tabs}
            home={home}
            assistant={assistant}
            team={team}
            topArticles={topArticles}
            statusBannerOn={statusBannerOn}
            canStartConversation={messengerEnabled}
            onLeaveFeedback={() => crossNavigate('feedback')}
            onOpenHelp={() => crossNavigate('help')}
            onOpenHelpArticle={(slug) => {
              setBackTarget({ tab: 'home', view: 'overview' })
              setActiveTab('help')
              handleHelpArticleSelect(slug)
            }}
            onStartConversation={() => {
              setBackTarget({ tab: 'home', view: 'overview' })
              openMessenger('new')
            }}
            onResumeMessenger={() => {
              setBackTarget({ tab: 'home', view: 'overview' })
              openMessenger()
            }}
            onOpenTicket={(conversationId) => {
              setBackTarget({ tab: 'home', view: 'overview' })
              openMessenger(conversationId, tabs.tickets ? 'tickets' : 'messages')
            }}
            onSeeChangelog={() => crossNavigate('changelog')}
            onOpenChangelogEntry={(id) => {
              setBackTarget({ tab: 'home', view: 'overview' })
              setActiveTab('changelog')
              handleChangelogEntrySelect(id)
            }}
          />
        </ViewTransition>
      )}

      {view === 'changelog' && (
        <ViewTransition
          id="changelog"
          kind="root"
          focusOnMount={focusIncoming}
          fallback={<WidgetChangelogListSkeleton />}
        >
          <WidgetChangelog teamName={teamName} onEntrySelect={handleChangelogEntrySelect} />
        </ViewTransition>
      )}

      {view === 'messenger' && (
        <ViewTransition
          id={`messenger-${conversationTarget ?? 'active'}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={<WidgetMessengerViewSkeleton isNew={conversationTarget === 'new'} />}
        >
          <WidgetMessenger
            key={`${conversationTarget ?? 'active'}:${messengerDraft?.nonce ?? 0}`}
            initialDraft={messengerDraft?.body}
            helpEnabled={tabs.help}
            onArticleSelect={handleHelpArticleSelect}
            conversationTarget={conversationTarget === null ? undefined : conversationTarget}
            // A fresh thread exists to be typed into; a resumed one to be read.
            // Mobile hosts skip it — the software keyboard would cover the thread.
            autofocusComposer={autofocusesComposer(
              conversationTarget,
              hostIsMobile,
              messengerDraft?.focusConversationId
            )}
            onReplyByEmailChange={setCanReplyByEmail}
          />
        </ViewTransition>
      )}

      {view === 'messages' && (
        <ViewTransition
          id="messages"
          kind="root"
          focusOnMount={focusIncoming}
          fallback={<WidgetConversationListSkeleton />}
        >
          <WidgetMessages
            teamName={teamName}
            assistant={assistant}
            canStartConversation={messengerEnabled}
            onOpenMessenger={openMessenger}
          />
        </ViewTransition>
      )}

      {view === 'tickets' && (
        <ViewTransition
          id="tickets"
          kind="root"
          focusOnMount={focusIncoming}
          fallback={<WidgetTicketListSkeleton />}
        >
          <WidgetTickets onOpenTicket={(id) => openMessenger(id, 'tickets')} />
        </ViewTransition>
      )}

      {view === 'changelog-detail' && selectedChangelogId && (
        <ViewTransition
          id={`changelog-${selectedChangelogId}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={<WidgetArticleSkeleton />}
        >
          <WidgetChangelogDetail entryId={selectedChangelogId} />
        </ViewTransition>
      )}

      {view === 'help' && (
        <ViewTransition
          id="help"
          kind="root"
          focusOnMount={focusIncoming}
          fallback={<WidgetHelpViewSkeleton />}
        >
          <WidgetHelp
            onArticleSelect={handleHelpArticleSelect}
            onCategorySelect={handleHelpCategorySelect}
            search={helpSearch}
            onSearchChange={setHelpSearch}
          />
        </ViewTransition>
      )}

      {view === 'help-category' && selectedCategory && (
        <ViewTransition
          id={`help-category-${selectedCategory.id}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={
            <WidgetHelpCategoryViewSkeleton
              categoryName={selectedCategory.name}
              hasIcon={!!selectedCategory.icon}
            />
          }
        >
          <WidgetHelpCategory
            categoryId={selectedCategory.id}
            categoryName={selectedCategory.name}
            categoryIcon={selectedCategory.icon}
            onArticleSelect={handleHelpCategoryArticleSelect}
            onCategorySelect={handleHelpSubcategorySelect}
            onCategoryUnavailable={handleHelpCategoryUnavailable}
          />
        </ViewTransition>
      )}

      {view === 'help-detail' && selectedHelpSlug && (
        <ViewTransition
          id={`help-detail-${selectedHelpSlug}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={<WidgetArticleSkeleton />}
        >
          <WidgetHelpDetail
            articleRef={selectedHelpSlug}
            onCategorySelect={(id, name) => handleHelpCategorySelect(id, name, null)}
            onArticleLink={handleHelpArticleLink}
            onAskQuestion={
              messengerEnabled
                ? () => {
                    // Back from the new thread returns to this article, not to
                    // the Messages list — the visitor was mid-read.
                    openMessenger('new', 'messages', { returnTo: 'help-detail' })
                  }
                : undefined
            }
          />
        </ViewTransition>
      )}

      {/* Keep home mounted (hidden) when viewing post detail so form state is preserved */}
      <div
        ref={feedbackViewRef}
        tabIndex={-1}
        className={
          view === 'feedback' || view === 'post-detail'
            ? view === 'feedback'
              ? 'flex flex-col h-full outline-none'
              : 'hidden'
            : 'hidden'
        }
      >
        {/* Kept mounted, so it can't use the remount-keyed ViewTransition;
            instead the same root entrance replays whenever it becomes visible:
            a CSS animation restarts when its hidden (display: none) wrapper
            shows again. Not on first paint, only once it has been hidden. */}
        <div
          className={cn(
            feedbackEntrance && [VIEW_ENTRANCE, 'slide-in-from-bottom-[10px]'],
            'flex flex-col h-full'
          )}
        >
          <WidgetHome
            initialPosts={allPosts}
            initialHasMore={postsHasMore}
            statuses={statuses}
            boards={liveBoards}
            boardPermissions={livePermissions}
            defaultBoard={defaultBoard}
            initialBoardSlug={initialBoardSlug}
            confirmedBoardSlugs={liveCapabilities?.boards.map((b) => b.slug) ?? null}
            composeRequest={composeRequest}
            collapseRequest={collapseRequest}
            onPostSelect={handlePostSelect}
            onPostCreated={handlePostCreated}
          />
        </div>
      </div>

      {view === 'post-detail' && selectedPostId && (
        <ViewTransition
          id={`post-${selectedPostId}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={<WidgetPostDetailSkeleton />}
        >
          <WidgetPostDetail postId={selectedPostId} statuses={statuses} />
        </ViewTransition>
      )}

      {view === 'success' && successPost && (
        // SuccessView is defined in this module — never suspends.
        <ViewTransition
          id={`success-${successPost.id}`}
          kind="push"
          focusOnMount={focusIncoming}
          fallback={null}
        >
          <SuccessView
            post={successPost}
            status={
              successPost.statusId
                ? (statuses.find((s) => s.id === successPost.statusId) ?? null)
                : null
            }
            // Vote gate follows the created post's board for the real actor
            // (livePermissions is refetched with the widget's Bearer identity).
            canVote={livePermissions?.[successPost.board.id]?.canVote ?? false}
            ensureSession={ensureSession}
            onOpenPost={() => {
              setSelectedPostId(successPost.id)
              setView('post-detail')
            }}
            onBack={handleBack}
          />
        </ViewTransition>
      )}
    </WidgetShell>
  )

  // Keep the selected post, article or thread above the error boundary. A
  // route reset would remount the widget on Home, losing the host's open command.
  return (
    <CatchBoundary getResetKey={() => views} errorComponent={ViewError}>
      {shell}
    </CatchBoundary>
  )
}

/** Post-submission confirmation: the created post with its vote button. */
function SuccessView({
  post,
  status,
  canVote,
  ensureSession,
  onOpenPost,
  onBack,
}: {
  post: SuccessPost
  status: { id: string; name: string; color: string } | null
  canVote: boolean
  ensureSession: () => Promise<boolean>
  onOpenPost: () => void
  onBack: () => void
}) {
  const intl = useIntl()
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2.5 px-4 pt-5 pb-3">
        <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary/15 shrink-0">
          <CheckCircleIcon className="w-4.5 h-4.5 text-primary-ink" />
        </div>
        <div>
          <p className="text-sm font-semibold text-foreground">
            <FormattedMessage
              id="widget.success.title"
              defaultMessage="Thanks for your feedback!"
            />
          </p>
          <p className="text-[11px] text-muted-foreground">
            {post.pendingReview ? (
              <FormattedMessage
                id="widget.success.pendingSubtitle"
                defaultMessage="Your post is waiting for review. Others will see it once the team approves it."
              />
            ) : (
              <FormattedMessage
                id="widget.success.subtitle"
                defaultMessage="Your post has been submitted."
              />
            )}
          </p>
        </div>
      </div>

      <div className="px-3">
        {/* Vote and open are siblings (a button-role ancestor would hide the
            vote button from assistive tech); the open button's ::after is
            stretched over the card so the whole card stays tappable. */}
        <div className="relative flex items-center gap-2 rounded-lg bg-muted/20 border border-border/50 px-2 py-2 hover:bg-muted/30 transition-colors">
          <div className="relative z-10 shrink-0">
            <WidgetVoteButton
              postId={post.id as PostId}
              voteCount={post.voteCount}
              onBeforeVote={canVote ? ensureSession : undefined}
              noAccessReason={
                canVote
                  ? undefined
                  : intl.formatMessage({
                      id: 'widget.vote.noAccess',
                      defaultMessage: "You don't have access to vote on this board",
                    })
              }
            />
          </div>
          <button
            type="button"
            onClick={onOpenPost}
            className="flex-1 min-w-0 text-start cursor-pointer outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring/50"
          >
            <h3 className="text-sm font-medium text-foreground line-clamp-2">{post.title}</h3>
            <div className="flex items-center gap-1.5 mt-0.5">
              {status && (
                <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                  <span
                    className="size-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: status.color }}
                  />
                  <span>{status.name}</span>
                </span>
              )}
              <span className="text-xs text-muted-foreground/60">{post.board.name}</span>
            </div>
          </button>
        </div>
      </div>

      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={onBack}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium text-foreground bg-muted/30 hover:bg-muted/50 rounded-lg border border-border/50 transition-colors"
        >
          <ArrowLeftIcon className="w-3.5 h-3.5 rtl:rotate-180" />
          <FormattedMessage id="widget.success.backToIdeas" defaultMessage="Back to posts" />
        </button>
      </div>
    </div>
  )
}
