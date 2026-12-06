import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { FormattedMessage } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { adminQueries } from '@/lib/client/queries/admin'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { useSessionContext, useUserRole } from '@/lib/client/hooks/use-root-context'
import type { OnboardingProgress } from '@/lib/server/onboarding-progress'
import type { LaunchStatus } from '@/lib/shared/launch-checklist'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isAdmin } from '@/lib/shared/roles'
import { useMarkLeftHome } from './left-home'

type Tabs = typeof import('@/lib/shared/launch-tabs')

interface SidebarLaunch {
  /** Steps done across every tab, and every step: the plan's one count. */
  done: number
  total: number
  /** Whether the dock and Help's Launch plan item show: one rule, see `launchPlanShown`. */
  shown: boolean
}

const STORAGE_PREFIX = 'quackback:launch-plan-dock:v2:'
/** This person's first-run markers, which Home loads for its tour offer and win cards. */
const PROGRESS_KEY = ['onboarding', 'progress'] as const

function readStored(key: string): SidebarLaunch | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<SidebarLaunch> | null
    if (!value || typeof value.done !== 'number' || typeof value.total !== 'number') return null
    return { done: value.done, total: value.total, shown: value.shown === true }
  } catch {
    return null
  }
}

function writeStored(key: string, value: SidebarLaunch) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable; the sidebar then shows only where the plan is loaded.
  }
}

/** The sidebar's view of the plan from a loaded launch status. */
function sidebarLaunch(
  tabs: Tabs,
  status: LaunchStatus,
  progress: OnboardingProgress | undefined,
  stored: SidebarLaunch | null
): SidebarLaunch {
  const plan = tabs.launchTabs(status)
  // This person's markers (win cards dismissed) load with Home and the
  // Launch plan page. Elsewhere, keep what the sidebar last knew, but only to
  // hide the plan: markers never bring it back, and a closed window or a
  // newly waiting module is in the status itself.
  const fromStatus = tabs.launchPlanShown(status, progress)
  const shown = progress || !fromStatus ? fromStatus : (stored?.shown ?? true)
  return { done: plan.done, total: plan.total, shown }
}

/**
 * The launch plan as the sidebar shows it. The sidebar is on every admin
 * page, so it never fetches: it reads what Home and the Launch plan page
 * loaded, and remembers the last state it saw for every other page.
 */
function useSidebarLaunch(): SidebarLaunch | null {
  // The plan is the owner's: a teammate who joins later has their own first run.
  const role = useUserRole()
  const canView = usePermission(PERMISSIONS.MEMBER_VIEW) && isAdmin(role)
  const userId = useSessionContext()?.user?.id
  const storageKey = canView && userId ? `${STORAGE_PREFIX}${userId}` : null
  const { data } = useQuery({ ...adminQueries.onboardingStatus(), enabled: false })
  const { data: progress } = useQuery<OnboardingProgress>({
    queryKey: PROGRESS_KEY,
    // Never run by the dock; declared so a refetch that reaches it (a broad
    // invalidation, a refocus) loads the markers instead of logging a missing
    // fetcher. Loaded on demand to keep the server function off the rail.
    queryFn: async () =>
      (await import('@/lib/server/functions/onboarding-progress')).getOnboardingProgressFn(),
    enabled: false,
  })
  const [state, setState] = useState<SidebarLaunch | null>(null)

  useEffect(() => {
    if (!storageKey) return
    const stored = readStored(storageKey)
    if (!data) {
      setState(stored)
      return
    }
    // The tabs carry the whole task catalogue: they load only once a page has
    // loaded the status, so the rail never carries them.
    let active = true
    void import('@/lib/shared/launch-tabs').then((tabs) => {
      if (!active) return
      const next = sidebarLaunch(tabs, data, progress, stored)
      writeStored(storageKey, next)
      setState(next)
    })
    return () => {
      active = false
    }
  }, [data, progress, storageKey])

  return storageKey ? state : null
}

/**
 * The sidebar's way back to the Launch plan page while the plan shows: steps
 * done across every tab, so it never says done while a tab is still open.
 */
export function LaunchPlanDock() {
  useMarkLeftHome()
  const dock = useSidebarLaunch()
  if (!dock?.shown) return null
  const percent = dock.total > 0 ? Math.round((dock.done / dock.total) * 100) : 0
  return (
    <Link
      to="/admin/getting-started"
      data-testid="launch-plan-dock"
      className="mb-2 flex flex-col gap-2 rounded-xl border border-border bg-background px-3 py-2.5 text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-muted-foreground"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="truncate font-semibold">
          <FormattedMessage id="onboarding.launch.name" defaultMessage="Launch plan" />
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          <FormattedMessage
            id="onboarding.tabs.dockCount"
            defaultMessage="{done} of {total}"
            values={{ done: dock.done, total: dock.total }}
          />
        </span>
      </span>
      <span aria-hidden="true" className="block h-1 overflow-hidden rounded-full bg-foreground/10">
        <span
          className="block h-full rounded-full bg-foreground motion-safe:transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </span>
    </Link>
  )
}

/**
 * Help's Launch plan item: shown exactly when the dock is. It mounts with the
 * menu, so the sidebar never waits on it.
 */
export function LaunchPlanInHelp({ children }: { children: ReactNode }) {
  return useSidebarLaunch()?.shown ? children : null
}

/** Whether the plan shows, as the sidebar knows it: Ctrl+K offers its page only then. */
export function useLaunchPlanShownInSidebar(): boolean {
  return useSidebarLaunch()?.shown === true
}
