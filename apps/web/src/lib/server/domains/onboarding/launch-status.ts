/**
 * The launch plan's inputs, read once: what the workspace has done, what the
 * caller may do, and which modules are on. The admin status function and the
 * setup emails both build their steps from this, so a step an email links to
 * is the step the plan shows.
 */
import type { PrincipalId } from '@quackback/ids'
import {
  db,
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  boards,
  changelogEntries,
  helpCenterArticles,
  integrations,
  invitation,
  principal,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getWidgetConfig } from '@/lib/server/domains/settings/settings.widget'
import { getSetupState } from '@/lib/shared/db-types'
import { permissionsForLegacyRole } from '@/lib/server/policy/permissions'
import { resolveFeatureFlags } from '@/lib/server/domains/settings/settings.types'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { hasEntitlement } from '@/lib/server/domains/settings/cloud/entitlements'
import { isAssistantConfigured } from '@/lib/server/domains/assistant'
import { detectFirstWin, internalWinScope, winOutcome } from '@/lib/server/activation-wins'
import { resolveModuleWins } from './module-wins'
import type { LaunchWinModule } from '@/lib/shared/db-types'
import {
  isLaunchWindowOpen,
  isWinCardWindowOpen,
  launchWindowFor,
} from '@/lib/shared/launch-window'
import { CURRENT_WIDGET_SDK_VERSION, widgetSdkNeedsUpdate } from '@/lib/shared/widget/sdk-version'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import type { Role } from '@/lib/shared/roles'
import { logger } from '@/lib/server/logger'
import { parseJsonOrNull } from '@/lib/server/domains/settings/settings.helpers'
import { brandImportSchema } from '@/lib/shared/schemas/portal-customise'
import { brandWebsiteGuess, brandWebsiteOf } from './brand-website-guess'

const log = logger.child({ component: 'launch-status' })

export interface LaunchStatusCaller {
  principalId: PrincipalId
  /**
   * The caller's own email, which whoever resolved the caller already holds:
   * the brand step guesses the company website from it.
   */
  email: string | null
  role: Role
  /** The caller's effective permissions: the brand step acts only with the one Customise needs. */
  permissions: Iterable<PermissionKey>
}

/**
 * The company website the brand step offers to import from: the one already
 * looked up for the workspace, else the one behind the caller's own email.
 * Null (a personal or academic address) shows the website field instead.
 */
function knownBrandDomain(metadata: Record<string, unknown> | null, email: string | null) {
  const lookup = metadata?.brandingLookup
  const recorded =
    lookup && typeof lookup === 'object' && 'domain' in lookup && typeof lookup.domain === 'string'
      ? brandWebsiteOf(lookup.domain)
      : null
  return recorded ?? (email ? brandWebsiteGuess(email) : null)
}

/** The module whose first customer is each outcome's win. */
const OUTCOME_WIN_MODULE: Partial<Record<string, LaunchWinModule>> = {
  product_feedback: 'feedback',
  internal: 'feedback',
  customer_support: 'support',
  help_center: 'helpCenter',
  status_page: 'status',
}

export async function loadLaunchStatus(caller: LaunchStatusCaller) {
  const [
    orgBoards,
    humanMembers,
    orgSettings,
    widgetConfig,
    connectedIntegration,
    helpArticle,
    publishedChangelog,
    statusComponent,
    tierLimits,
    assistantEntitled,
  ] = await Promise.all([
    db.query.boards.findMany({
      columns: { id: true, slug: true, access: true },
      where: isNull(boards.deletedAt),
    }),
    // Teammates only (admin/member) — portal role=user must not complete "invite"
    db
      .select({
        id: principal.id,
        // Rides the same read: any team invitation sent, joined or not.
        teamInvited: sql<boolean>`exists (select 1 from ${invitation} where ${invitation.kind} = 'team')`,
      })
      .from(principal)
      .where(and(eq(principal.type, 'user'), inArray(principal.role, ['admin', 'member']))),
    db.query.settings.findFirst(),
    getWidgetConfig(),
    // Writers store 'active' or 'paused' (a pending row never finished
    // connecting). A paused one is still installed, so it counts.
    db.query.integrations.findFirst({
      columns: { id: true },
      where: inArray(integrations.status, ['active', 'paused']),
    }),
    // The help center step is to publish: a draft does not complete it.
    db.query.helpCenterArticles.findFirst({
      columns: { id: true },
      where: and(isNull(helpCenterArticles.deletedAt), isNotNull(helpCenterArticles.publishedAt)),
    }),
    db.query.changelogEntries.findFirst({
      columns: { id: true },
      where: and(isNull(changelogEntries.deletedAt), isNotNull(changelogEntries.publishedAt)),
    }),
    db.query.statusComponents.findFirst({
      columns: { id: true },
      where: componentReadFilter('team'),
    }),
    getTierLimits(),
    hasEntitlement('aiAssistant'),
  ])

  const setupState = getSetupState(orgSettings?.setupState ?? null)
  const launchWindow = launchWindowFor({ setupState, workspaceCreatedAt: orgSettings?.createdAt })
  const flags = resolveFeatureFlags(orgSettings?.featureFlags)
  const modulesOn = (
    [
      ['feedback', flags.feedback],
      ['support', flags.supportInbox],
      ['helpCenter', flags.helpCenter],
      ['status', flags.statusPage],
    ] as const
  )
    .filter(([, on]) => on)
    .map(([module]) => module as LaunchWinModule)
  // Wins are looked up while a win card can still show; after that, only stamps count.
  const firstWins = await resolveModuleWins(
    setupState,
    modulesOn,
    orgSettings ? { workspaceId: orgSettings.id, principalId: caller.principalId } : null,
    { detect: isWinCardWindowOpen(launchWindow) }
  )
  // The primary goal's win is its module's: read it from the wins just
  // resolved when they cover that module, so the page asks the database once.
  const primaryModule = OUTCOME_WIN_MODULE[winOutcome(setupState)]
  const primaryKnown =
    primaryModule != null &&
    modulesOn.includes(primaryModule) &&
    (firstWins[primaryModule] != null || isWinCardWindowOpen(launchWindow))
  const firstWin = primaryKnown
    ? {
        reached: firstWins[primaryModule!] != null,
        reachedAt: firstWins[primaryModule!] ?? null,
      }
    : await detectFirstWin(setupState)
  const permissions = permissionsForLegacyRole(caller.role)
  const effective = new Set(caller.permissions)
  // The icon or the header logo: Import and Customise set either.
  const hasBranding = Boolean(orgSettings?.logoKey || orgSettings?.headerLogoKey)
  const metadata = parseJsonOrNull<Record<string, unknown>>(orgSettings?.metadata ?? null)
  const brandImport = brandImportSchema.safeParse(metadata?.brandImport)
  const hasWidgetEnabled = widgetConfig.enabled === true
  // Messenger is "live" when the widget is on and the Messages tab is shown.
  const hasMessengerEnabled = hasWidgetEnabled && (widgetConfig.tabs?.messenger ?? true)
  const hasIntegration = Boolean(connectedIntegration)
  // The Agent answers unless it is switched off or paused; both default to on.
  const assistantDeployment = widgetConfig.messenger?.assistant
  const hasAgentAnswering =
    (assistantDeployment?.enabled ?? true) && (assistantDeployment?.respond ?? true)
  const hasInternalBoard = orgBoards.some((board) => board.access.view === 'team')
  const publicBoard = orgBoards.find((board) => board.access.view === 'anonymous')
  const hasPublicBoard = Boolean(publicBoard)
  // A private team plan: the team board its win is judged on, whose access
  // settings decide who sees it.
  const teamScope =
    winOutcome(setupState) === 'internal' ? await internalWinScope(setupState) : null
  const teamBoard = teamScope
    ? orgBoards.find((board) => board.id === teamScope.boardId)
    : undefined

  log.debug(
    {
      has_boards: orgBoards.length > 0,
      member_count: humanMembers.length,
      has_branding: hasBranding,
      has_widget: hasWidgetEnabled,
      has_messenger: hasMessengerEnabled,
      has_help_article: Boolean(helpArticle),
      has_published_changelog: Boolean(publishedChangelog),
      has_status_component: Boolean(statusComponent),
      use_case: setupState?.useCase,
    },
    'fetch onboarding status'
  )
  return {
    hasBoards: orgBoards.length > 0,
    hasPublicBoard,
    publicBoardId: publicBoard?.id ?? null,
    publicBoardSlug: publicBoard?.slug ?? null,
    teamBoardSlug: teamBoard?.slug ?? null,
    publicBoardPath: publicBoard ? `/?board=${encodeURIComponent(publicBoard.slug)}` : null,
    publicBoardLinkCopiedAt: setupState?.activationMilestones?.publicBoardLinkCopiedAt ?? null,
    statusLinkCopiedAt: setupState?.activationMilestones?.statusLinkCopiedAt ?? null,
    helpCenterLinkCopiedAt: setupState?.activationMilestones?.helpCenterLinkCopiedAt ?? null,
    tried: setupState?.activationMilestones?.tried ?? {},
    hasInternalBoard,
    memberCount: humanMembers.length,
    hasTeamInvite: humanMembers.some((member) => member.teamInvited),
    hasBranding,
    brandDomain: knownBrandDomain(metadata, caller.email),
    brandImportedFrom: brandImport.success ? brandImport.data.host : null,
    hasWidgetInstalled: Boolean(orgSettings?.widgetInstalledFirstSeenAt),
    widgetOriginHost: orgSettings?.widgetInstalledOriginHost ?? null,
    widgetLastDetectedAt: orgSettings?.widgetInstalledLastSeenAt
      ? orgSettings.widgetInstalledLastSeenAt.toISOString()
      : null,
    widgetSdkVersion: orgSettings?.widgetInstalledSdkVersion ?? null,
    currentWidgetSdkVersion: CURRENT_WIDGET_SDK_VERSION,
    widgetSdkNeedsUpdate:
      Boolean(orgSettings?.widgetInstalledFirstSeenAt) &&
      widgetSdkNeedsUpdate(orgSettings?.widgetInstalledSdkVersion, CURRENT_WIDGET_SDK_VERSION),
    hasWidgetEnabled,
    hasMessengerEnabled,
    hasAgentAnswering,
    hasHelpArticle: Boolean(helpArticle),
    hasPublishedChangelog: Boolean(publishedChangelog),
    hasStatusComponent: Boolean(statusComponent),
    hasIntegration,
    hasFirstWin: firstWin.reached,
    firstWinAt: firstWin.reachedAt,
    firstWins,
    launchWindow,
    inLaunchWindow: isLaunchWindowOpen(launchWindow),
    useCase: setupState?.goals?.[0] ?? setupState?.useCase ?? null,
    goals: setupState?.goals,
    feedbackPrivate: setupState?.feedbackPrivate,
    taskResolutions: setupState?.taskResolutions ?? {},
    boardCount: orgBoards.length,
    maxBoards: tierLimits.maxBoards,
    goalManaged: Boolean(
      orgSettings &&
      (orgSettings.managedFieldPaths as string[]).some(
        (path) => path === 'workspace.useCase' || path === 'workspace'
      )
    ),
    permissions: {
      settingsManage: permissions.has(PERMISSIONS.SETTINGS_MANAGE),
      boardManage: permissions.has(PERMISSIONS.BOARD_MANAGE),
      memberManage: permissions.has(PERMISSIONS.MEMBER_MANAGE),
      // The Customise editor and Import check this on the caller's own permissions.
      brandingManage: effective.has(PERMISSIONS.SETTINGS_BRANDING),
      // Trying a module as the test customer takes what finishing it takes.
      tryFeedback:
        effective.has(PERMISSIONS.POST_SET_STATUS) &&
        effective.has(PERMISSIONS.POST_CREATE) &&
        effective.has(PERMISSIONS.POST_VIEW_PRIVATE),
      trySupport: effective.has(PERMISSIONS.CONVERSATION_REPLY),
      integrationManage: permissions.has(PERMISSIONS.INTEGRATION_MANAGE),
      helpCenterManage: permissions.has(PERMISSIONS.HELP_CENTER_MANAGE),
      assistantManage: permissions.has(PERMISSIONS.AI_CUSTOMER_MANAGE),
    },
    features: {
      supportInbox: flags.supportInbox,
      helpCenter: flags.helpCenter,
      statusPage: flags.statusPage,
      changelog: flags.changelog,
      feedback: flags.feedback,
      integrations: tierLimits.features.integrations,
      // Quackback AI can answer only on a plan that includes it and with a model configured.
      assistant: assistantEntitled && isAssistantConfigured(),
    },
  }
}
