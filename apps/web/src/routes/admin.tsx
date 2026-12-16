import { lazy, Suspense, useEffect, type ComponentProps } from 'react'
import { createFileRoute, Outlet, useRouterState } from '@tanstack/react-router'
import { IntlProvider } from 'react-intl'
import { SearchPaletteProvider } from '@/components/admin/ask/search-palette'
import { isFullPageAdminPath, isLauncherShownAdminPath } from '@/components/admin/admin-full-page'
import { AdminWorkspaceFrame } from '@/components/admin/admin-workspace-frame'
import { AdminAreaMessages } from '@/components/admin/admin-area-messages'
import { useAdminPresence } from '@/lib/client/hooks/use-admin-presence'
import { DEFAULT_LOCALE, loadAdminMessages, seedAdminAreas } from '@/lib/shared/i18n'
import { fetchUserAvatar } from '@/lib/server/functions/portal'
import { adminQueries } from '@/lib/client/queries/admin'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { unreadCountQuery } from '@/lib/client/hooks/use-notifications-queries'
import { getLatestVersion, isNewerVersion } from '@/lib/server/functions/version'
import { AdminProductTourProvider } from '@/components/onboarding/admin-product-tour'
import { AdminSidebar } from '@/components/admin/admin-sidebar'
import { ArticleModal, ChangelogModal, PostModal } from '@/components/admin/entity-modals'
import { TooltipProvider } from '@/components/ui/tooltip'
import { UpdateBanner } from '@/components/admin/update-banner'
import { GithubStarPromptGate } from '@/components/admin/github-star-prompt-gate'
import { PlanNoticeBanner } from '@/components/admin/plan-notice-banner'
import { presentPlanNotice } from '@/lib/shared/plan-notice'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'
import type { PlanLimitsNotice } from '@/lib/server/domains/plan-limits/plan-limits.notice'
import { getPlanNotice } from '@/lib/server/functions/plan-notice'
import { CloudQuackbackWidget } from '@/components/shared/cloud-quackback-widget'
import { FileViewerProvider, scrollToMessage } from '@/components/shared/files/file-viewer-context'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createRouteContextMemo } from '@/lib/client/route-context-memo'
import type { requireWorkspaceRole } from '@/lib/server/functions/workspace-utils'
import {
  useGithubStarPrompt,
  useFeatureFlag,
  useProductEnabled,
  useHasPermission,
} from '@/lib/client/hooks/use-root-context'
import { useToasterLocale } from '@/components/ui/use-toaster-locale'
import { ErrorNoticeLanguage } from '@/lib/client/error-notice-words'
import adminThemeCss from '@/styles/admin-theme.css?url'

/** What the admin pages read from the role guard's answer. */
type AdminGuard = Pick<
  Awaited<ReturnType<typeof requireWorkspaceRole>>,
  'user' | 'principal' | 'permissions'
>

/**
 * The role guard's answer holds for every admin page until the viewer or
 * their role changes, so navigations and preloads share one call (see
 * route-context-memo.ts for what expires it).
 */
const adminGuard = createRouteContextMemo<AdminGuard>()

async function loadAdminGuard(callbackUrl: string): Promise<AdminGuard> {
  const { requireWorkspaceRole } = await import('@/lib/server/functions/workspace-utils')
  // The page being opened rides along so a signed-out visitor returns to it.
  const { user, principal, permissions } = await requireWorkspaceRole({
    data: { allowedRoles: ['admin', 'member'], callbackUrl },
  })
  return { user, principal, permissions }
}

export const Route = createFileRoute('/admin')({
  // The admin theme (site palette, Figtree and Bricolage, the focus ring). Linked here, not
  // in globals.css, so the portal and the widget never load it.
  head: () => ({
    links: [
      { rel: 'stylesheet', href: adminThemeCss },
      {
        rel: 'preload',
        href: '/fonts/figtree-latin.woff2',
        as: 'font',
        type: 'font/woff2',
        crossOrigin: 'anonymous',
      },
      {
        rel: 'preload',
        href: '/fonts/bricolage-grotesque-latin.woff2',
        as: 'font',
        type: 'font/woff2',
        crossOrigin: 'anonymous',
      },
    ],
  }),
  validateSearch: (
    search: Record<string, unknown>
  ): { post?: string; entry?: string; article?: string } => {
    const next: { post?: string; entry?: string; article?: string } = {}
    if (typeof search.post === 'string') next.post = search.post
    if (typeof search.entry === 'string') next.entry = search.entry
    if (typeof search.article === 'string') next.article = search.article
    return next
  },
  beforeLoad: async ({ location }) => {
    // Skip auth for public admin routes (login, signup)
    // These are child routes but should be publicly accessible
    const publicPaths = ['/admin/login', '/admin/signup']
    if (publicPaths.includes(location.pathname)) {
      return {}
    }

    // Only team members (admin, member roles) can access admin dashboard
    // Portal users (role='user') don't have access to this.
    // The role guard throws a sign-in redirect for an unauthenticated visitor.
    const { user, principal, permissions } = await adminGuard.get(() =>
      loadAdminGuard(location.href)
    )

    return {
      user,
      principal,
      permissions,
    }
  },
  loader: async ({ context, location }) => {
    // Skip for public admin routes (login, signup) - they have their own layouts
    const publicPaths = ['/admin/login', '/admin/signup']
    if (publicPaths.includes(location.pathname)) {
      return {
        user: null,
        initialUserData: null,
        latestVersion: null,
        updateBannerDismissedVersion: null,
        currentUser: null,
        planNotice: null,
        planLimits: null,
        inLaunchWindow: false,
        locale: DEFAULT_LOCALE,
        messages: await loadAdminMessages(DEFAULT_LOCALE),
      }
    }

    // Auth is already validated in beforeLoad - user and principal are guaranteed here
    const { user, principal } = context as {
      user: NonNullable<typeof context.user>
      principal: NonNullable<typeof context.principal>
    }
    // The rail's review badge is only asked for by viewers who can act on it.
    const warmModeration =
      isProductEnabled(context.settings?.featureFlags, 'feedback') &&
      (context.permissions ?? []).includes(PERMISSIONS.POST_APPROVE)

    // Without member.view, a custom role reads the narrowed plan limits notice.
    // Every admin page runs this loader, so a failed read never fails the layout.
    const canViewMembers = (context.permissions ?? []).includes(PERMISSIONS.MEMBER_VIEW)

    const locale = context.personLocale ?? DEFAULT_LOCALE
    // Plan limits ride on this loader, and only with plan billing on, so an
    // install without it pays no request and no code for them.
    const planLimitsOn = Boolean(context.cloudEnabled)
    const [avatarData, latestRelease, planNotice, messages, launchWindow, , , planLimits] =
      await Promise.all([
        fetchUserAvatar({
          data: { userId: user.id, fallbackImageUrl: user.image },
        }),
        // Cloud workspaces are upgraded for their owners, so only a
        // self-hosted install hears about new releases.
        context.sectionDomainsCloud ? null : getLatestVersion(),
        getPlanNotice().catch(() => null),
        // The plan limits strip's words ride the layout's catalogue, and only
        // with plan billing on.
        Promise.all([
          loadAdminMessages(locale),
          planLimitsOn ? seedAdminAreas(locale, 'adminPlanLimits') : { areaMessages: undefined },
        ]).then(([admin, planLimitsWords]) => ({ ...admin, ...planLimitsWords.areaMessages })),
        // Only cloud loads the help launcher, so only cloud asks whether to hide it.
        context.cloudEnabled
          ? import('@/lib/server/functions/onboarding-progress')
              .then((module) => module.getLaunchWindowOpenFn())
              .catch(() => ({ open: false }))
          : { open: false },
        // The rail's unread badge rides the document rather than a request of
        // its own after hydration. Unreadable now, it is left to the bell.
        context.queryClient.ensureQueryData(unreadCountQuery()).catch(() => null),
        // The same goes for the count of posts waiting for review.
        warmModeration
          ? context.queryClient.ensureQueryData(adminQueries.moderationStatus()).catch(() => null)
          : null,
        // Without member.view, the narrowed notice: no team details.
        planLimitsOn
          ? import('@/lib/server/functions/plan-limits')
              .then((module): Promise<PlanLimitsPage | PlanLimitsNotice> =>
                canViewMembers ? module.getPlanLimitsSummaryFn() : module.getPlanLimitsNoticeFn()
              )
              .catch(() => null)
          : null,
      ])

    const latestVersion =
      latestRelease && isNewerVersion(__APP_VERSION__, latestRelease.version) ? latestRelease : null

    const initialUserData = {
      name: user.name,
      email: user.email,
      avatarUrl: avatarData.avatarUrl,
      chatAvailability: (principal.chatAvailability ?? 'online') as 'online' | 'away',
    }

    return {
      user,
      initialUserData,
      latestVersion,
      updateBannerDismissedVersion: context.updateBannerDismissedVersion ?? null,
      planNotice,
      planLimits,
      inLaunchWindow: launchWindow.open,
      locale,
      messages,
      currentUser: {
        name: user.name,
        email: user.email,
        principalId: principal.id,
      },
    }
  },
  // The layout loader (avatar/version/plan-notice/messages) is stable across
  // intra-admin navigation, so cache it for 5 min instead of re-running the
  // Promise.all on every child route change.
  staleTime: 5 * 60 * 1000,
  component: AdminLayout,
})

function useEntityIdFromUrl(key: 'post' | 'entry' | 'article'): string | undefined {
  return useRouterState({
    select: (s) => {
      const value = (s.location.search as { post?: string; entry?: string; article?: string })[key]
      return value
    },
  })
}

/**
 * The post, changelog entry and article modals any admin page opens from the
 * URL. They read the location and permissions themselves, so opening one (a
 * search-only navigation) renders them and not the layout around them. Each opens
 * at once, its content loading inside it (entity-modals.tsx) with the page's area strings.
 */
function EntityModals({
  currentUser,
}: {
  currentUser: ComponentProps<typeof PostModal>['currentUser'] | null
}) {
  const postId = useEntityIdFromUrl('post')
  const entryId = useEntityIdFromUrl('entry')
  const articleId = useEntityIdFromUrl('article')
  const onRoadmap = useRouterState({
    select: (s) =>
      s.location.pathname === '/admin/roadmap' || s.location.pathname.startsWith('/admin/roadmap/'),
  })
  const canViewChangelogDrafts = useHasPermission(PERMISSIONS.CHANGELOG_VIEW_DRAFT)
  const canManageHelpCenter = useHasPermission(PERMISSIONS.HELP_CENTER_MANAGE)
  const feedbackEnabled = useProductEnabled('feedback')
  const changelogEnabled = useProductEnabled('changelog')
  const helpCenterEnabled = useProductEnabled('helpCenter')

  return (
    <AdminAreaMessages>
      {currentUser && feedbackEnabled && postId && !onRoadmap && (
        <PostModal postId={postId} currentUser={currentUser} />
      )}
      {changelogEnabled && canViewChangelogDrafts && entryId && (
        <ChangelogModal entryId={entryId} />
      )}
      {helpCenterEnabled && canManageHelpCenter && articleId && (
        <ArticleModal articleId={articleId} />
      )}
    </AdminAreaMessages>
  )
}

/**
 * The first navigation after hydration reuses the guard this document was
 * rendered with instead of asking the server again. Each part is selected:
 * the route context is a new object after every navigation, the parts are not.
 */
function useSeedAdminGuard() {
  const user = Route.useRouteContext({ select: (context) => context.user })
  const principal = Route.useRouteContext({ select: (context) => context.principal })
  const permissions = Route.useRouteContext({ select: (context) => context.permissions })
  useEffect(() => {
    if (user && principal && permissions) adminGuard.seed({ user, principal, permissions })
  }, [user, principal, permissions])
}

function AdminLayout() {
  const {
    initialUserData,
    latestVersion,
    updateBannerDismissedVersion,
    planNotice,
    planLimits,
    inLaunchWindow,
    currentUser,
    locale,
    messages,
  } = Route.useLoaderData()
  useSeedAdminGuard()
  useToasterLocale(locale)

  // Mark team members online for conversation routing across the whole admin (not just
  // the inbox), but only when the support inbox feature is on.
  const conversationsEnabled = useFeatureFlag('supportInbox')
  useAdminPresence(Boolean(initialUserData) && conversationsEnabled)

  // For public routes (login, signup), render just the outlet without the admin layout
  if (!initialUserData) {
    return <Outlet />
  }

  return (
    <IntlProvider locale={locale} defaultLocale={DEFAULT_LOCALE} messages={messages}>
      <ErrorNoticeLanguage />
      <SearchPaletteProvider>
        <AdminProductTourProvider>
          <TooltipProvider delay={0}>
            <AdminContent
              initialUserData={initialUserData}
              latestVersion={latestVersion}
              updateBannerDismissedVersion={updateBannerDismissedVersion}
              planNotice={planNotice}
              planLimits={planLimits}
              inLaunchWindow={inLaunchWindow}
              currentUser={currentUser}
            />
          </TooltipProvider>
        </AdminProductTourProvider>
      </SearchPaletteProvider>
    </IntlProvider>
  )
}

/** The plan limits banner, in a chunk of its own that only a workspace with plan billing loads. */
const PlanLimitsStrip = lazy(() => import('@/components/admin/plan-limits/plan-limits-banner'))

/**
 * The plan strip: the plan limits banner while the workspace is over its
 * plan, which stands in for the ended-trial strip when it shows, and the
 * plan notice.
 */
function PlanStrip({
  planNotice,
  planLimits,
}: Pick<ReturnType<typeof Route.useLoaderData>, 'planNotice' | 'planLimits'>) {
  // Only a banner that shows stands in: with paused features alone, the
  // ended-trial strip stays to say why they stopped. The same rule as
  // `planLimitsBannerShows`, inline so every admin page loads no extra chunk.
  const bannerShows =
    planLimits?.enabled === true &&
    (planLimits.phase === 'grace' ||
      (planLimits.phase === 'enforced' &&
        planLimits.issues.length +
          ('withheldIssues' in planLimits ? planLimits.withheldIssues.length : 0) >
          0))
  const hideNotice = bannerShows && presentPlanNotice(planNotice)?.ended === true
  return (
    <>
      {planLimits ? (
        <Suspense fallback={null}>
          <PlanLimitsStrip initial={planLimits} />
        </Suspense>
      ) : null}
      {hideNotice ? null : <PlanNoticeBanner notice={planNotice} />}
    </>
  )
}

/**
 * The Cloud help launcher. The corner launcher shows on Home only (elsewhere
 * it covers page controls such as the inbox send button), and stays hidden in
 * the launch window too (it reads like the workspace's own Messenger). Help,
 * Contact us opens the panel from any page. It reads the path itself so only
 * it renders again when that changes.
 */
function AdminHelpLauncher({ inLaunchWindow }: { inLaunchWindow: boolean }) {
  const onHome = useRouterState({
    select: (s) => isLauncherShownAdminPath(s.location.pathname),
  })
  return <CloudQuackbackWidget launcherHidden={inLaunchWindow || !onHome} />
}

function AdminContent({
  initialUserData,
  latestVersion,
  updateBannerDismissedVersion,
  planNotice,
  planLimits,
  inLaunchWindow,
  currentUser,
}: Pick<
  ReturnType<typeof Route.useLoaderData>,
  | 'initialUserData'
  | 'latestVersion'
  | 'updateBannerDismissedVersion'
  | 'planNotice'
  | 'planLimits'
  | 'inLaunchWindow'
  | 'currentUser'
>) {
  const githubStarPrompt = useGithubStarPrompt()
  // Full-page routes (portal Customise) keep the frame, the app sidebar folded away.
  const fullPage = useRouterState({ select: (s) => isFullPageAdminPath(s.location.pathname) })
  return (
    <>
      <AdminHelpLauncher inLaunchWindow={inLaunchWindow} />
      <AdminWorkspaceFrame
        collapsed={fullPage}
        sidebar={
          initialUserData && (
            <AdminSidebar
              initialUserData={initialUserData}
              latestVersion={latestVersion}
              planNotice={planNotice}
              planLimits={planLimits}
            />
          )
        }
        notices={
          <>
            <PlanStrip planNotice={planNotice} planLimits={planLimits} />
            <UpdateBanner
              latestVersion={latestVersion}
              dismissedVersion={updateBannerDismissedVersion}
            />
          </>
        }
      >
        <FileViewerProvider onJumpToMessage={scrollToMessage}>
          <AdminAreaMessages>
            <Outlet />
          </AdminAreaMessages>
        </FileViewerProvider>
      </AdminWorkspaceFrame>
      <EntityModals currentUser={currentUser} />
      {/* Self-hosted only: the one-time GitHub star ask, after a ship moment. */}
      {githubStarPrompt ? <GithubStarPromptGate /> : null}
    </>
  )
}
