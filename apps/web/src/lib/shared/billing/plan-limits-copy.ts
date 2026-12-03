/**
 * The words for plan limits, shared by the Plan limits page, the billing
 * usage card and the downgrade dialog, so every surface says the same thing
 * about the same row. Pure: the date comes in already formatted. The strip
 * over every admin page and its sidebar line word themselves (see
 * `components/admin/plan-limits/plan-limits-words`).
 */
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'
import {
  PLAN_FEATURES,
  type PlanFeatureDefinition,
  type PlanFeatureKey,
} from '@/lib/server/domains/plan-limits/plan-limits.features'
import { PLAN_CATALOGUE, type PlanId } from '@/lib/server/domains/settings/cloud/cloud.types'
import { PLAN_ONLY_FEATURES } from '@/lib/server/domains/settings/plan-only-features'
import { PLAN_NUMERIC_CAPS, type PlanCapKey } from './plan-downgrade'

/**
 * A plan limits calendar day (YYYY-MM-DD) as an instant to format with
 * `timeZone: 'UTC'`, so it reads as the same date for every viewer.
 */
export function planLimitsDay(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`)
}

/**
 * The day a plan limits surface names: during grace the last full day to fix
 * (`deadlineDay`), after it the day things paused (the date of `graceEndsAt`).
 * Null when there is none.
 */
export function planLimitsShownDay(
  limits: Pick<PlanLimitsPage, 'phase' | 'deadlineDay' | 'graceEndsAt'>
): Date | null {
  if (limits.phase === 'grace') return limits.deadlineDay ? planLimitsDay(limits.deadlineDay) : null
  return limits.graceEndsAt ? planLimitsDay(limits.graceEndsAt.slice(0, 10)) : null
}

/**
 * Date options for a plan limits day: the given format, with the year added
 * only when the day falls in another year than `now`, both read on the UTC
 * calendar the day is named in.
 */
export function planLimitsDateOptions(
  day: Date | null,
  options: Intl.DateTimeFormatOptions,
  now: Date = new Date()
): Intl.DateTimeFormatOptions {
  if (!day || day.getUTCFullYear() === now.getUTCFullYear()) return options
  return { ...options, year: 'numeric' }
}

/** "on the Free plan", or "on this plan" when no plan is named. */
const onPlan = (plan: string | null | undefined) => (plan ? `on the ${plan} plan` : 'on this plan')

/** A grace date is ahead (future tense); an enforced one has passed (present tense). */
export type PlanLimitsTense = 'grace' | 'enforced'

/** The plan limits states that show anything at all. */
export function isPlanLimitsOver(
  limits: Pick<PlanLimitsPage, 'enabled' | 'phase'> | null | undefined
): limits is Pick<PlanLimitsPage, 'enabled' | 'phase'> & { phase: PlanLimitsTense } {
  return Boolean(limits?.enabled) && (limits?.phase === 'grace' || limits?.phase === 'enforced')
}

/** Short row names, as on the billing usage card. */
export const PLAN_CAP_LABELS: Record<PlanCapKey | 'aiTokensPerMonth' | 'emailsPerMonth', string> = {
  maxBoards: 'Boards',
  maxPosts: 'Posts',
  maxTeamSeats: 'Team seats',
  maxStatusComponents: 'Status components',
  maxCustomRoles: 'Custom roles',
  maxSendingDomains: 'Sending domains',
  maxInboundEmailAddresses: 'Inbound email addresses',
  maxHelpCenterLocales: 'Help center languages',
  maxStatusSubscribers: 'Status subscribers',
  maxStatusMonitors: 'Checked monitors',
  aiTokensPerMonth: 'AI usage',
  emailsPerMonth: 'Emails',
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What happens to the excess of a cap: after `date` while in grace, now once enforced. */
export function capConsequence(
  key: PlanCapKey,
  excess: number,
  tense: PlanLimitsTense,
  date: string,
  plan?: string | null
): string {
  const grace = tense === 'grace'
  const on = (line: string) => `After ${date}, ${line}`
  switch (key) {
    case 'maxBoards':
      return grace
        ? on(
            `${plural(excess, 'board becomes', 'boards become')} read-only. Their posts stay visible.`
          )
        : `${plural(excess, 'board is', 'boards are')} read-only. Their posts stay visible.`
    case 'maxTeamSeats':
      return grace
        ? on(
            `${plural(excess, 'teammate loses', 'teammates lose')} admin access until a seat frees up.`
          )
        : `${plural(excess, 'teammate has', 'teammates have')} no admin access until a seat frees up.`
    case 'maxStatusComponents':
      return grace
        ? on(`${plural(excess, 'component is', 'components are')} hidden from your status page.`)
        : `${plural(excess, 'component is', 'components are')} hidden from your status page.`
    case 'maxCustomRoles':
      return grace
        ? on('custom roles are locked. People on them keep their access.')
        : `Custom roles are locked ${onPlan(plan)}. People on them keep their access.`
    case 'maxSendingDomains':
      return grace
        ? on(
            `${plural(excess, 'sending domain pauses', 'sending domains pause')}. Email goes from your default address.`
          )
        : `Paused ${onPlan(plan)}. Email goes from your default address.`
    case 'maxHelpCenterLocales':
      return grace
        ? on(`${plural(excess, 'language is', 'languages are')} locked. Published pages stay live.`)
        : `${plural(excess, 'language is', 'languages are')} locked ${onPlan(plan)}. Published pages stay live.`
    case 'maxPosts':
      return 'New posts stop at the cap. Existing posts stay.'
    case 'maxInboundEmailAddresses':
      return 'No new addresses. Existing ones keep working.'
    case 'maxStatusSubscribers':
      return 'New sign-ups stop at the cap. Existing subscribers keep getting updates.'
    case 'maxStatusMonitors': {
      const history = excess === 1 ? 'Its history stays.' : 'Their history stays.'
      return grace
        ? on(`${plural(excess, 'checked monitor pauses', 'checked monitors pause')}. ${history}`)
        : `${plural(excess, 'checked monitor is', 'checked monitors are')} paused. ${history}`
    }
  }
}

/** The quiet note under an information row: nothing to fix, only new ones stop. */
export function infoRowNote(row: { key: string; message: string; cap: number }): string {
  if (row.key === 'aiTokensPerMonth' || row.key === 'emailsPerMonth') return `${row.message}.`
  // The billing usage card says the same.
  if (row.key === 'maxPosts') return `New posts stop at ${row.cap}. Existing posts stay.`
  if (row.key === 'maxStatusSubscribers') {
    return `New sign-ups stop at ${row.cap}. Existing subscribers keep getting updates.`
  }
  if (row.key === 'maxStatusMonitors') {
    return row.cap === 0
      ? 'Checks pause after 7 days. Monitors and their history stay.'
      : `Checks on monitors over ${row.cap} pause after 7 days. Monitors and their history stay.`
  }
  return capConsequence(row.key as PlanCapKey, 0, 'enforced', '')
}

/**
 * The line under a paid feature's name: what pauses after the date, or that it is
 * paused on the plan. "Nothing is deleted" is said once for the page, not here.
 */
export function featureConsequence(
  key: PlanFeatureKey,
  count: number,
  tense: PlanLimitsTense,
  plan?: string | null
): string {
  if (tense === 'enforced') {
    const paused = `Paused ${onPlan(plan)}.`
    if (key === 'sso') return `${paused} Your team signs in with email links.`
    if (key === 'customDomain') return `${paused} Links go to your workspace address.`
    if (key === 'aiAssistant') return `${paused} New conversations go to your team.`
    return paused
  }
  switch (key) {
    case 'webhooks':
      return `Deliveries to ${plural(count, 'endpoint', 'endpoints')} pause.`
    case 'workflows':
      return `${plural(count, 'live workflow pauses', 'live workflows pause')}.`
    case 'integrations':
      return 'Sync and notifications pause.'
    case 'customDomain':
      return 'Pauses. Links go to your workspace address.'
    case 'customCss':
      return 'Pauses on your portal.'
    case 'sso':
      return 'Pauses. Your team signs in with email links.'
    case 'aiAssistant':
      return 'Pauses. New conversations go to your team.'
    case 'aiArticleTranslation':
      return 'New translations pause. Published ones stay.'
    default:
      return 'Pauses.'
  }
}

const lowerFirst = (label: string) =>
  /^[A-Z][a-z]/.test(label) ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : label

function capLine(key: PlanCapKey, cap: number | null): string {
  const noun = PLAN_CAP_LABELS[key].toLowerCase()
  return cap === null ? `Unlimited ${noun}` : `Up to ${cap} ${noun}`
}

/**
 * What `target` keeps of this page, at most five short lines: its caps for
 * every row over (boards and posts read as one line when both are
 * unlimited), then the paused features it includes.
 */
export function keepEverythingLines(
  limits: Pick<PlanLimitsPage, 'issues' | 'infoRows' | 'featureIssues'>,
  target: PlanId
): string[] {
  const caps = PLAN_NUMERIC_CAPS[target]
  const keys = new Set<string>([
    ...limits.issues.map((issue) => issue.key),
    ...limits.infoRows.map((row) => row.key),
  ])
  const lines: string[] = []
  if (
    keys.has('maxBoards') &&
    keys.has('maxPosts') &&
    caps.maxBoards === null &&
    caps.maxPosts === null
  ) {
    lines.push('Unlimited boards and posts')
    keys.delete('maxBoards')
    keys.delete('maxPosts')
  }
  for (const key of Object.keys(caps) as PlanCapKey[]) {
    // A cap of none says nothing the plan keeps.
    if (keys.has(key) && caps[key] !== 0) lines.push(capLine(key, caps[key]))
  }
  const features = limits.featureIssues
    .filter((feature) => planIncludesFeature(target, feature.key))
    .map((feature, index) => (index === 0 ? feature.label : lowerFirst(feature.label)))
  if (features.length > 0) lines.push(joinAll(features))
  return lines.slice(0, 5)
}

function joinAll(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * Whether a catalogue plan includes a paid feature: its grant, or for a
 * feature no grant carries, the plan's own feature flag.
 */
export function planIncludesFeature(plan: PlanId, key: PlanFeatureKey): boolean {
  const definition: PlanFeatureDefinition = PLAN_FEATURES[key]
  if (definition.entitlement) return PLAN_CATALOGUE[plan].grants.includes(definition.entitlement)
  const flag = definition.tierFeature as keyof (typeof PLAN_ONLY_FEATURES)[PlanId] | null
  return flag !== null && PLAN_ONLY_FEATURES[plan][flag] === true
}

const PLANS_BY_RANK = (Object.keys(PLAN_CATALOGUE) as PlanId[]).sort(
  (a, b) => PLAN_CATALOGUE[a].rank - PLAN_CATALOGUE[b].rank
)

/**
 * The plan that keeps everything: the lowest plan above the current one whose
 * caps fit every cap over and which includes every paused feature. The top
 * plan when none does; null on the top plan or with no plan.
 */
export function keepEverythingPlan(
  limits: Pick<PlanLimitsPage, 'plan' | 'issues' | 'featureIssues'>
): PlanId | null {
  if (!limits.plan) return null
  const current = PLAN_CATALOGUE[limits.plan].rank
  const higher = PLANS_BY_RANK.filter((plan) => PLAN_CATALOGUE[plan].rank > current)
  const covers = (plan: PlanId) =>
    limits.issues.every((issue) => {
      const cap = PLAN_NUMERIC_CAPS[plan][issue.key as PlanCapKey]
      return cap === undefined || cap === null || issue.used <= cap
    }) && limits.featureIssues.every((feature) => planIncludesFeature(plan, feature.key))
  return higher.find(covers) ?? higher[higher.length - 1] ?? null
}
