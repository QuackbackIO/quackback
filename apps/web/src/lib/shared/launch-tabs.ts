import type { LaunchWinModule, OnboardingOutcome } from '@/lib/shared/db-types'
import {
  BRAND_STEP_ID,
  LAUNCH_LIVE_STEP,
  buildGoalTasks,
  isOpenLaunchStep,
  launchOutcome,
  type LaunchStatus,
  type LaunchTask,
} from '@/lib/shared/launch-checklist'
import { isWinInCardWindow } from '@/lib/shared/launch-window'

/**
 * The launch plan as tabs: "Workspace" first, then one tab for each module
 * that is on. Each module tab ends with that module's own first customer, so
 * a support-first owner's conversations count as much as a feedback board's
 * posts. Goals only order the tabs; the modules that are on decide which
 * tabs there are, so a workspace with no goals stored gets the same plan.
 */

/** A module with a launch tab. Changelog has none: its page prompts for the first update. */
export type LaunchModule = LaunchWinModule

export type LaunchTabId = 'workspace' | LaunchModule

/** Product order: the order of modules no goal put first. */
export const LAUNCH_MODULES: readonly LaunchModule[] = [
  'feedback',
  'support',
  'helpCenter',
  'status',
]

const GOAL_MODULE: Record<OnboardingOutcome, LaunchModule> = {
  product_feedback: 'feedback',
  internal: 'feedback',
  customer_support: 'support',
  help_center: 'helpCenter',
  status_page: 'status',
}

/** The goal whose steps make up a module's tab. */
const MODULE_GOAL: Record<LaunchModule, OnboardingOutcome> = {
  feedback: 'product_feedback',
  support: 'customer_support',
  helpCenter: 'help_center',
  status: 'status_page',
}

/** The steps each module tab takes from that goal's plan, in order, before its first win. */
const MODULE_STEP_IDS: Record<LaunchModule, readonly string[]> = {
  feedback: ['create-board', 'try-feedback', 'distribute-feedback'],
  support: ['try-messenger', 'set-up-quinn', 'connect-messenger'],
  helpCenter: ['help-article', 'share-help-center'],
  status: ['add-status-service', 'try-status-email', 'share-status-page'],
}

const WORKSPACE_LIVE = {
  id: 'onboarding.tabs.live.workspace',
  defaultMessage: 'Your workspace is created',
} as const

export interface LaunchTab {
  id: LaunchTabId
  /** The tab's first row: what setup already made live, always done. Null when nothing is live yet. */
  live: { id: string; defaultMessage: string } | null
  /** The steps after the live row, a module tab's first win last. */
  steps: LaunchTask[]
  /** Rows done, ready or skipped, the live row included. */
  done: number
  /** Every row, the live row included. */
  total: number
  /** A module tab whose first customer has arrived. Never true for Workspace. */
  won: boolean
  /** Workspace with every step done or skipped: it has no first win to wait for. */
  settled: boolean
  /** The step to open when the tab opens: the first one still to do, or null. */
  next: LaunchTask | null
  /** The owner can do something here now: its next step is not the wait for a customer. */
  actionable: boolean
}

export interface LaunchTabs {
  tabs: LaunchTab[]
  /** The tab the card opens on. */
  openTab: LaunchTabId
  /** Rows done across every tab, and every row: the dock's count. */
  done: number
  total: number
  /** Every module tab has its first customer. */
  allWon: boolean
}

function moduleOn(status: LaunchStatus, module: LaunchModule): boolean {
  const features = status.features
  if (module === 'feedback') return features?.feedback ?? true
  if (module === 'support') return features?.supportInbox ?? false
  if (module === 'helpCenter') return features?.helpCenter ?? false
  return features?.statusPage ?? false
}

/** Tab order: the owner's goals first, then any other module that is on, in product order. */
export function launchModules(status: LaunchStatus): LaunchModule[] {
  const fromGoals = (status.goals ?? []).map((goal) => GOAL_MODULE[goal])
  const ordered = [...new Set([...fromGoals, ...LAUNCH_MODULES])]
  return ordered.filter((module) => moduleOn(status, module))
}

/**
 * When a module got its first customer. A workspace that records only one
 * win credits it to the primary goal's module, as the single plan did.
 */
export function moduleWonAt(status: LaunchStatus, module: LaunchModule): string | null {
  if (status.firstWins) return status.firstWins[module] ?? null
  if (!status.hasFirstWin) return null
  return GOAL_MODULE[launchOutcome(status)] === module ? (status.firstWinAt ?? 'reached') : null
}

const isSettled = (task: LaunchTask) => task.isCompleted || task.isReady || task.isSkipped
const isWin = (task: LaunchTask) => task.classification === 'first_win'
/** A step that tries the module as the test customer, or sees the AI agent answer one. */
export const isTryStep = (task: LaunchTask) =>
  task.id === 'try-feedback' ||
  task.id === 'try-messenger' ||
  task.id === 'try-status-email' ||
  (task.id === 'set-up-quinn' && task.variant === 'answer')

function makeTab(id: LaunchTabId, live: LaunchTab['live'], steps: LaunchTask[]): LaunchTab {
  const win = steps.find(isWin)
  const won = win?.isCompleted === true
  const next = won ? null : (steps.find((task) => !task.isReady && isOpenLaunchStep(task)) ?? null)
  const done = (live ? 1 : 0) + steps.filter(isSettled).length
  const total = (live ? 1 : 0) + steps.length
  return {
    id,
    live,
    steps,
    done,
    total,
    won,
    settled: !win && steps.every(isSettled),
    next,
    actionable: next != null && !isWin(next),
  }
}

function moduleTab(status: LaunchStatus, module: LaunchModule): LaunchTab {
  const privateBoard = module === 'feedback' && status.feedbackPrivate === true
  const goal = privateBoard ? 'internal' : MODULE_GOAL[module]
  // Each tab's share step and win are judged on its own module's first customer.
  const tasks = buildGoalTasks(
    { ...status, hasFirstWin: moduleWonAt(status, module) != null },
    goal
  )
  // A team-only board's first win needs a teammate, so its invite moves here.
  const ids = privateBoard ? ['create-board', 'invite-team'] : MODULE_STEP_IDS[module]
  const chores = ids
    .map((stepId) => tasks.find((task) => task.id === stepId))
    .filter((task): task is LaunchTask => task != null)
  // An unbuilt board is a step to do, not something live.
  const boardStep = chores.find((task) => task.id === 'create-board')
  const steps = [
    ...chores.filter((task) => !(task.id === 'create-board' && task.isCompleted)),
    tasks.find(isWin)!,
  ]
  const liveKey = privateBoard ? 'private' : module
  const live = boardStep && !boardStep.isCompleted ? null : LAUNCH_LIVE_STEP[liveKey]
  return makeTab(module, live, steps)
}

function workspaceTab(status: LaunchStatus, modules: LaunchModule[]): LaunchTab {
  const tasks = buildGoalTasks(status, launchOutcome(status))
  const inviteInFeedback = status.feedbackPrivate === true && modules.includes('feedback')
  const ids = inviteInFeedback ? [BRAND_STEP_ID] : [BRAND_STEP_ID, 'invite-team']
  const steps = ids
    .map((stepId) => tasks.find((task) => task.id === stepId))
    .filter((task): task is LaunchTask => task != null)
  return makeTab('workspace', WORKSPACE_LIVE, steps)
}

/**
 * The tabs the Home card, the Launch plan page, the dock and the setup emails
 * all read. The card opens on the first tab with a step the owner can do now;
 * tabs only waiting on a customer come after.
 */
export function launchTabs(status: LaunchStatus): LaunchTabs {
  const modules = launchModules(status)
  const tabs = [
    workspaceTab(status, modules),
    ...modules.map((module) => moduleTab(status, module)),
  ]
  const open =
    tabs.find((tab) => tab.actionable) ??
    tabs.find((tab) => tab.id !== 'workspace' && !tab.won) ??
    tabs[0]
  const moduleTabs = tabs.filter((tab) => tab.id !== 'workspace')
  return {
    tabs,
    openTab: open.id,
    done: tabs.reduce((sum, tab) => sum + tab.done, 0),
    total: tabs.reduce((sum, tab) => sum + tab.total, 0),
    allWon: moduleTabs.length > 0 && moduleTabs.every((tab) => tab.won),
  }
}

/** One person's own choices about the plan, kept in their onboarding markers. */
export interface LaunchPlanMarkers {
  /** They dismissed the first-win card of the plan's first version, which had one win. */
  firstWinShownAt?: string
  feedbackWinShownAt?: string
  supportWinShownAt?: string
  helpCenterWinShownAt?: string
  statusWinShownAt?: string
}

/** The marker a module's win card is dismissed with. */
export const WIN_SHOWN_MARKER = {
  feedback: 'feedbackWinShownAt',
  support: 'supportWinShownAt',
  helpCenter: 'helpCenterWinShownAt',
  status: 'statusWinShownAt',
} as const satisfies Record<LaunchModule, keyof LaunchPlanMarkers>

/** Whether this person dismissed a module's win card. The one-win card counted for the primary goal's module. */
export function winCardDismissed(
  status: LaunchStatus,
  markers: LaunchPlanMarkers | undefined,
  module: LaunchModule
): boolean {
  if (markers?.[WIN_SHOWN_MARKER[module]]) return true
  return Boolean(markers?.firstWinShownAt) && GOAL_MODULE[launchOutcome(status)] === module
}

/**
 * The modules whose first customer still gets a win card for this person:
 * won after setup, within {@link WIN_CARD_DAYS} days of it, and not dismissed.
 * Newest first.
 */
export function pendingWinCards(
  status: LaunchStatus,
  markers: LaunchPlanMarkers | undefined
): LaunchModule[] {
  return launchModules(status)
    .map((module) => ({ module, at: moduleWonAt(status, module) }))
    .filter(
      ({ module, at }) =>
        at != null &&
        isWinInCardWindow(at, status.launchWindow) &&
        !winCardDismissed(status, markers, module)
    )
    .sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!))
    .map(({ module }) => module)
}

/**
 * Whether the launch plan shows for this person, everywhere it shows (Home,
 * the Launch plan page, the sidebar dock, Help's item and Ctrl+K): in the
 * launch window, until every module tab has its first customer and this
 * person dismissed each of their win cards. Skipping never ends it, since a
 * first customer cannot be skipped.
 */
export function launchPlanShown(
  status: LaunchStatus | undefined,
  markers: LaunchPlanMarkers | undefined
): boolean {
  if (status?.inLaunchWindow !== true) return false
  const tabs = launchTabs(status)
  if (!tabs.allWon) return true
  return !launchModules(status).every((module) => winCardDismissed(status, markers, module))
}

/** Whether the plan still has anything to wait for: some module tab without its first customer. */
export function launchPlanWaiting(status: LaunchStatus): boolean {
  return !launchTabs(status).allWon
}

/**
 * Whether the launch plan leads the owner's Home: while it shows for them.
 * Before their markers load, while any module still waits on its first customer.
 */
export function launchPlanLeadsHome(
  status: LaunchStatus | undefined,
  markers: LaunchPlanMarkers | undefined
): boolean {
  if (status?.inLaunchWindow !== true) return false
  return markers ? launchPlanShown(status, markers) : launchPlanWaiting(status)
}

/** The step a tab offers once it only waits on a customer: the one that shares its page. */
const SHARE_STEP: Record<LaunchModule, string | null> = {
  feedback: 'distribute-feedback',
  support: 'connect-messenger',
  helpCenter: 'share-help-center',
  status: 'share-status-page',
}

export interface LaunchEmailFocus {
  module: LaunchModule
  /** The goal the module's tab is built from: what the email's share link and wording follow. */
  goal: OnboardingOutcome
  /** The step the email names: the tab's next step, or its share step once it only waits. */
  step: LaunchTask
}

/**
 * What the setup emails are about: the module tab nearest its first customer
 * (fewest steps left before the wait; the earlier tab on a tie) and the one
 * step it needs next. Once a tab only waits on a customer, the email names
 * the step that shares its page rather than the wait itself. Null once every
 * module has its first customer.
 */
export function launchEmailFocus(status: LaunchStatus): LaunchEmailFocus | null {
  const open = launchTabs(status).tabs.filter(
    (tab): tab is LaunchTab & { id: LaunchModule } => tab.id !== 'workspace' && !tab.won
  )
  if (open.length === 0) return null
  // Trying a module as the test customer happens in the app; the emails work
  // toward a real customer, so they name the steps that get one.
  const emailable = (task: LaunchTask) =>
    !isWin(task) && !isTryStep(task) && !task.isReady && isOpenLaunchStep(task)
  const left = (tab: LaunchTab) => tab.steps.filter(emailable).length
  const tab = open.reduce((best, candidate) => (left(candidate) < left(best) ? candidate : best))
  const privateBoard = tab.id === 'feedback' && status.feedbackPrivate === true
  const shareId = privateBoard ? 'invite-team' : SHARE_STEP[tab.id]
  const share = shareId ? tab.steps.find((task) => task.id === shareId) : undefined
  const win = tab.steps.find(isWin)!
  const step = tab.steps.find(emailable) ?? share ?? win
  return { module: tab.id, goal: privateBoard ? 'internal' : MODULE_GOAL[tab.id], step }
}

/** The plan as the sidebar dock and Help item show it. */
export interface SidebarLaunch {
  /** Steps done across every tab, and every step: the plan's one count. */
  done: number
  total: number
  /** Whether the dock and Help's Launch plan item show: one rule, see `launchPlanShown`. */
  shown: boolean
}

/**
 * The sidebar's view of the plan from a loaded launch status. This person's
 * markers (win cards dismissed) load with Home and the Launch plan page.
 * Elsewhere the sidebar keeps what it last knew, but only to hide the plan:
 * markers never bring it back, and a closed window or a newly waiting module
 * is in the status itself.
 */
export function sidebarLaunch(
  status: LaunchStatus,
  markers: LaunchPlanMarkers | undefined,
  stored: SidebarLaunch | null
): SidebarLaunch {
  const plan = launchTabs(status)
  const fromStatus = launchPlanShown(status, markers)
  const shown = markers || !fromStatus ? fromStatus : (stored?.shown ?? true)
  return { done: plan.done, total: plan.total, shown }
}
