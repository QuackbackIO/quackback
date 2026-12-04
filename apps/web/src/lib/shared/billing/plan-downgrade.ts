import {
  canonicalPlanId,
  isPlanId,
  type PlanId,
} from '@/lib/server/domains/settings/cloud/cloud.types'
import type { PlanUsageLine } from './plan-usage'

/**
 * Numeric caps a workspace must fit before switching to that plan
 * (null = unlimited). Usage meters (AI, email, API) are not deletable
 * resources and are omitted.
 */
export const PLAN_NUMERIC_CAPS: Record<
  PlanId,
  {
    maxBoards: number | null
    maxPosts: number | null
    maxTeamSeats: number | null
    maxStatusComponents: number | null
    maxCustomRoles: number | null
    maxSendingDomains: number | null
    maxInboundEmailAddresses: number | null
    maxHelpCenterLocales: number | null
    maxStatusSubscribers: number | null
    maxStatusMonitors: number | null
  }
> = {
  free: {
    maxBoards: 1,
    maxPosts: 50,
    maxTeamSeats: 1,
    maxStatusComponents: 3,
    maxCustomRoles: 0,
    maxSendingDomains: 0,
    maxInboundEmailAddresses: 1,
    maxHelpCenterLocales: 1,
    maxStatusSubscribers: 100,
    maxStatusMonitors: 0,
  },
  pro: {
    maxBoards: null,
    maxPosts: null,
    maxTeamSeats: 5,
    maxStatusComponents: 10,
    maxCustomRoles: 0,
    maxSendingDomains: 1,
    maxInboundEmailAddresses: 1,
    maxHelpCenterLocales: 1,
    maxStatusSubscribers: 250,
    maxStatusMonitors: 10,
  },
  business: {
    maxBoards: null,
    maxPosts: null,
    maxTeamSeats: 20,
    maxStatusComponents: 25,
    maxCustomRoles: 5,
    maxSendingDomains: 3,
    maxInboundEmailAddresses: 2,
    maxHelpCenterLocales: 3,
    maxStatusSubscribers: 1000,
    maxStatusMonitors: 50,
  },
  enterprise: {
    maxBoards: null,
    maxPosts: null,
    maxTeamSeats: null,
    maxStatusComponents: null,
    maxCustomRoles: null,
    maxSendingDomains: null,
    maxInboundEmailAddresses: null,
    maxHelpCenterLocales: null,
    maxStatusSubscribers: null,
    maxStatusMonitors: 200,
  },
}

/**
 * The status monitor limits that are not counts, per plan: the shortest check
 * interval (null = no plan floor; every install still has 30 seconds) and the
 * locations each checked monitor is checked from. They never block a plan
 * change: a lower plan's floor applies at schedule time.
 */
export const PLAN_STATUS_MONITOR_LIMITS: Record<
  PlanId,
  { minStatusMonitorIntervalSeconds: number | null; maxStatusMonitorLocations: number | null }
> = {
  free: { minStatusMonitorIntervalSeconds: null, maxStatusMonitorLocations: 0 },
  pro: { minStatusMonitorIntervalSeconds: 60, maxStatusMonitorLocations: 1 },
  business: { minStatusMonitorIntervalSeconds: 30, maxStatusMonitorLocations: 1 },
  enterprise: { minStatusMonitorIntervalSeconds: 30, maxStatusMonitorLocations: 1 },
}

export const FREE_PLAN_CAPS = PLAN_NUMERIC_CAPS.free

export type PlanCapKey = keyof (typeof PLAN_NUMERIC_CAPS)[PlanId]
export type FreeCapKey = PlanCapKey

export type PlanDowngradeIssue = {
  key: PlanCapKey
  used: number
  cap: number
  message: string
  actionLabel: string
  href: string
}

export type FreeDowngradeIssue = PlanDowngradeIssue

const RESOURCE: Record<PlanCapKey, { singular: string; plural: string; href: string }> = {
  maxBoards: { singular: 'board', plural: 'boards', href: '/admin/settings/boards' },
  maxPosts: { singular: 'post', plural: 'posts', href: '/admin/feedback' },
  maxTeamSeats: { singular: 'seat', plural: 'seats', href: '/admin/settings/members' },
  maxStatusComponents: {
    singular: 'status component',
    plural: 'status components',
    href: '/admin/settings/status',
  },
  maxStatusMonitors: {
    singular: 'checked monitor',
    plural: 'checked monitors',
    href: '/admin/status',
  },
  maxCustomRoles: {
    singular: 'custom role',
    plural: 'custom roles',
    href: '/admin/settings/members',
  },
  maxSendingDomains: {
    singular: 'sending domain',
    plural: 'sending domains',
    href: '/admin/settings/domains',
  },
  maxInboundEmailAddresses: {
    singular: 'inbound email address',
    plural: 'inbound email addresses',
    href: '/admin/settings/channels/email',
  },
  maxHelpCenterLocales: {
    singular: 'help center language',
    plural: 'help center languages',
    href: '/admin/settings/help-center?tab=domains-languages',
  },
  maxStatusSubscribers: {
    singular: 'status subscriber',
    plural: 'status subscribers',
    href: '/admin/status?view=subscribers',
  },
}

/**
 * Plan features a downgrade can turn off, in display order, with the plans
 * that include each. Features that were running keep running for 7 days
 * after the drop, then pause, are kept, and come back on upgrade (MCP, AI
 * insights and the audit log stop at once). Copilot drafts and the REST API
 * are on every plan, so no downgrade loses them.
 */
/** A paid feature a plan change can pause, by the key the admin words it by. */
export type PlanLostFeatureKey =
  | 'customDomain'
  | 'workflows'
  | 'sso'
  | 'aiAssistant'
  | 'aiTranslation'
  | 'webhooks'
  | 'statusMonitors'
  | 'mcp'
  | 'auditLog'

const PLAN_FEATURES: ReadonlyArray<{
  key: PlanLostFeatureKey
  lost: string
  plans: readonly PlanId[]
}> = [
  {
    key: 'customDomain',
    lost: 'Your custom domain pauses after 7 days. Links go to your workspace address.',
    plans: ['pro', 'business', 'enterprise'],
  },
  {
    key: 'workflows',
    lost: 'Live workflows pause after 7 days.',
    plans: ['business', 'enterprise'],
  },
  {
    key: 'sso',
    lost: 'Single sign-on pauses after 7 days. Your team signs in with email links.',
    plans: ['enterprise'],
  },
  {
    key: 'aiAssistant',
    lost: 'The AI assistant pauses after 7 days. AI insights pause now.',
    plans: ['pro', 'business', 'enterprise'],
  },
  {
    key: 'aiTranslation',
    lost: 'AI article translation pauses after 7 days. Published translations stay.',
    plans: ['business', 'enterprise'],
  },
  {
    key: 'webhooks',
    lost: 'Webhooks pause after 7 days.',
    plans: ['pro', 'business', 'enterprise'],
  },
  {
    key: 'statusMonitors',
    lost: 'Checked monitors pause after 7 days. Their history stays.',
    plans: ['pro', 'business', 'enterprise'],
  },
  {
    key: 'mcp',
    lost: 'MCP access pauses.',
    plans: ['pro', 'business', 'enterprise'],
  },
  {
    key: 'auditLog',
    lost: 'The audit log is hidden. New entries are still recorded.',
    plans: ['enterprise'],
  },
]

function lostFeatures(fromPlanId: string, toPlanId: string): typeof PLAN_FEATURES {
  const from = canonicalPlanId(fromPlanId)
  const to = canonicalPlanId(toPlanId)
  if (!isPlanId(from) || !isPlanId(to)) return []
  return PLAN_FEATURES.filter(
    (feature) => feature.plans.includes(from) && !feature.plans.includes(to)
  )
}

export function usedByKey(lines: readonly PlanUsageLine[]): Record<string, number> {
  return Object.fromEntries(lines.map((line) => [line.key, line.used]))
}

/** Numeric caps to check usage against (null or absent = unlimited). */
export type PlanCaps = Partial<Record<PlanCapKey, number | null>>

/**
 * Caps that never block a plan change, shown as information. Existing posts
 * always stay: a plan below its post cap only stops new ones. Checked
 * monitors over a lower cap pause and keep their history.
 */
export const NON_BLOCKING_CAP_KEYS: readonly PlanCapKey[] = ['maxPosts', 'maxStatusMonitors']

const ALL_CAP_KEYS = Object.keys(RESOURCE) as PlanCapKey[]

/** Usage over `caps`, one issue per key in `keys` (every cap key by default). */
export function capIssues(
  used: Record<string, number>,
  caps: PlanCaps,
  keys: readonly PlanCapKey[] = ALL_CAP_KEYS
): PlanDowngradeIssue[] {
  const issues: PlanDowngradeIssue[] = []
  for (const key of ALL_CAP_KEYS) {
    if (!keys.includes(key)) continue
    const cap = caps[key]
    if (cap == null) continue
    const count = used[key] ?? 0
    if (count <= cap) continue
    const remove = count - cap
    const noun = RESOURCE[key]
    const unit = remove === 1 ? noun.singular : noun.plural
    const have = count === 1 ? noun.singular : noun.plural
    issues.push({
      key,
      used: count,
      cap,
      message: `You have ${count} out of ${cap} ${have}`,
      actionLabel: `Remove ${remove} ${unit}`,
      href: noun.href,
    })
  }
  return issues
}

/** What must be resolved before switching to `planId`. Posts never block. */
export function planDowngradeIssues(
  used: Record<string, number>,
  planId: string
): PlanDowngradeIssue[] {
  const id = canonicalPlanId(planId)
  if (!isPlanId(id)) return []
  return capIssues(
    used,
    PLAN_NUMERIC_CAPS[id],
    ALL_CAP_KEYS.filter((key) => !NON_BLOCKING_CAP_KEYS.includes(key))
  )
}

/** A cap that is over but needs no fix: shown, never blocking. */
export type PlanCapInfo = { key: PlanCapKey; used: number; cap: number; message: string }

/** Usage over `planId`'s non-blocking caps (posts, checked monitors), for display only. */
export function planDowngradeInfo(used: Record<string, number>, planId: string): PlanCapInfo[] {
  const id = canonicalPlanId(planId)
  if (!isPlanId(id)) return []
  return capIssues(used, PLAN_NUMERIC_CAPS[id], NON_BLOCKING_CAP_KEYS).map(
    ({ key, used: count, cap, message }) => ({ key, used: count, cap, message })
  )
}

export function freeDowngradeIssues(used: Record<string, number>): PlanDowngradeIssue[] {
  return planDowngradeIssues(used, 'free')
}

/**
 * The paid features a change from `fromPlanId` to `toPlanId` pauses. Going to
 * Free from an unknown plan counts from Business, the plan a trial runs on.
 */
function downgradeFeatures(
  fromPlanId: string | null | undefined,
  toPlanId: string
): typeof PLAN_FEATURES {
  if (canonicalPlanId(toPlanId) === 'free') {
    const from = fromPlanId ? canonicalPlanId(fromPlanId) : 'business'
    return lostFeatures(isPlanId(from) ? from : 'business', 'free')
  }
  return fromPlanId ? lostFeatures(fromPlanId, toPlanId) : []
}

export function featuresDisabledOnFree(planId: string | null | undefined): string[] {
  return downgradeFeatures(planId, 'free').map((feature) => feature.lost)
}

export function featuresDisabledOnDowngrade(
  fromPlanId: string | null | undefined,
  toPlanId: string
): string[] {
  return downgradeFeatures(fromPlanId, toPlanId).map((feature) => feature.lost)
}

/** The keys of `featuresDisabledOnDowngrade`'s lines, in the same order, for the admin to word. */
export function featureKeysDisabledOnDowngrade(
  fromPlanId: string | null | undefined,
  toPlanId: string
): PlanLostFeatureKey[] {
  return downgradeFeatures(fromPlanId, toPlanId).map((feature) => feature.key)
}
