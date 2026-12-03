/**
 * The words of the plan limits strip over every admin page and its sidebar
 * line, in the teammate's language. Each clause is a whole sentence worded by
 * its cap or feature key, with the language's own plurals; the date comes in
 * already formatted. Its strings are their own message area (`adminPlanLimits`),
 * which the admin layout seeds only with plan billing on.
 */
import type { IntlShape } from 'react-intl'
import type { PlanFeatureKey } from '@/lib/server/domains/plan-limits/plan-limits.features'
import { isPlanLimitsOver } from '@/lib/shared/billing/plan-limits-copy'
import {
  planLimitsBannerShows,
  planLimitsIssueCount,
  planLimitsLink,
  type PlanLimitsBannerLimits,
  type PlanLimitsLinkKind,
} from '@/lib/shared/billing/plan-limits-shown'

/** The link's words: the plan limits page, or the plans to compare. */
export function planLimitsLinkLabel(intl: IntlShape, kind: PlanLimitsLinkKind): string {
  return kind === 'review'
    ? intl.formatMessage({ id: 'admin.planLimits.link.review', defaultMessage: 'Review issues' })
    : intl.formatMessage({ id: 'admin.planLimits.link.compare', defaultMessage: 'Compare plans' })
}

/** What is paused for a cap over, as a sentence; null for a cap that pauses nothing. */
function pausedCapSentence(intl: IntlShape, issue: { key: string; used: number; cap: number }) {
  const count = issue.used - issue.cap
  switch (issue.key) {
    case 'maxBoards':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.boards',
          defaultMessage: '{count, plural, one {# board is} other {# boards are}} read-only.',
        },
        { count }
      )
    case 'maxTeamSeats':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.seats',
          defaultMessage:
            '{count, plural, one {# teammate has} other {# teammates have}} no admin access.',
        },
        { count }
      )
    case 'maxStatusComponents':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.statusComponents',
          defaultMessage:
            '{count, plural, one {# status component is} other {# status components are}} hidden.',
        },
        { count }
      )
    case 'maxCustomRoles':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.customRoles',
        defaultMessage: 'Custom roles are locked.',
      })
    case 'maxSendingDomains':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.sendingDomains',
          defaultMessage:
            '{count, plural, one {# sending domain is} other {# sending domains are}} paused.',
        },
        { count }
      )
    case 'maxHelpCenterLocales':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.helpCenterLanguages',
          defaultMessage:
            '{count, plural, one {# help center language is} other {# help center languages are}} locked.',
        },
        { count }
      )
    case 'maxStatusMonitors':
      return intl.formatMessage(
        {
          id: 'admin.planLimits.paused.statusMonitors',
          defaultMessage:
            '{count, plural, one {# checked monitor is} other {# checked monitors are}} paused.',
        },
        { count }
      )
    default:
      return null
  }
}

/** A cap over whose count the viewer does not get, said without a number. */
function withheldSentence(intl: IntlShape, key: string): string | null {
  if (key !== 'maxTeamSeats') return null
  return intl.formatMessage({
    id: 'admin.planLimits.paused.someSeats',
    defaultMessage: 'Some teammates have no admin access.',
  })
}

function pausedFeatureSentence(intl: IntlShape, key: PlanFeatureKey): string {
  switch (key) {
    case 'customDomain':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.customDomain',
        defaultMessage: 'Your custom domain is paused.',
      })
    case 'sso':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.sso',
        defaultMessage: 'Single sign-on is paused.',
      })
    case 'webhooks':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.webhooks',
        defaultMessage: 'Webhooks are paused.',
      })
    case 'workflows':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.workflows',
        defaultMessage: 'Workflows are paused.',
      })
    case 'integrations':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.integrations',
        defaultMessage: 'Integrations are paused.',
      })
    case 'customCss':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.customCss',
        defaultMessage: 'Custom CSS is paused.',
      })
    case 'aiAssistant':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.aiAssistant',
        defaultMessage: 'The AI assistant is paused.',
      })
    case 'aiArticleTranslation':
      return intl.formatMessage({
        id: 'admin.planLimits.paused.aiArticleTranslation',
        defaultMessage: 'AI article translation is paused.',
      })
    default:
      return intl.formatMessage({
        id: 'admin.planLimits.paused.otherFeature',
        defaultMessage: 'A paid feature is paused.',
      })
  }
}

/**
 * What is paused, caps first, then features: at most two sentences, then a
 * count of the rest ("2 more things are paused.").
 */
export function pausedSummaryText(
  intl: IntlShape,
  limits: Pick<PlanLimitsBannerLimits, 'issues' | 'featureIssues' | 'withheldIssues'>
): string {
  const sentences = [
    ...limits.issues.map((issue) => pausedCapSentence(intl, issue)),
    ...(limits.withheldIssues ?? []).map((key) => withheldSentence(intl, key)),
    ...limits.featureIssues.map((feature) => pausedFeatureSentence(intl, feature.key)),
  ].filter((s): s is string => s !== null)
  const shown = sentences.slice(0, 2)
  const rest = sentences.length - shown.length
  if (rest > 0) {
    shown.push(
      intl.formatMessage(
        {
          id: 'admin.planLimits.paused.more',
          defaultMessage:
            '{count, plural, one {# more thing is paused.} other {# more things are paused.}}',
        },
        { count: rest }
      )
    )
  }
  return shown.join(' ')
}

export interface PlanLimitsBannerWords {
  tone: 'grace' | 'enforced'
  title: string
  body: string
  /** The link's label, or null when this viewer has nowhere to go (see `planLimitsLink`). */
  action: string | null
}

/**
 * The strip's words, or null when it shows nothing: no plan billing, nothing
 * is over, or only paused features remain once enforced (each of those pages
 * carries its own line, and an ended trial keeps its strip).
 */
export function planLimitsBannerWords(
  intl: IntlShape,
  limits: Omit<PlanLimitsBannerLimits, 'graceEndsAt' | 'deadlineDay'>,
  date: string
): PlanLimitsBannerWords | null {
  if (!isPlanLimitsOver(limits) || !planLimitsBannerShows(limits)) return null
  const title = limits.planName
    ? intl.formatMessage(
        {
          id: 'admin.planLimits.title',
          defaultMessage: "Your workspace is over the {plan} plan's limits.",
        },
        { plan: limits.planName }
      )
    : intl.formatMessage({
        id: 'admin.planLimits.titleNoPlan',
        defaultMessage: "Your workspace is over its plan's limits.",
      })
  const ask = intl.formatMessage({
    id: 'admin.planLimits.askBilling',
    defaultMessage: 'Ask someone who manages billing to upgrade.',
  })
  const link = planLimitsLink(limits)
  const action = link ? planLimitsLinkLabel(intl, link.kind) : null
  if (limits.phase === 'enforced') {
    const back = limits.canManageBilling
      ? intl.formatMessage({
          id: 'admin.planLimits.comeBack',
          defaultMessage: 'They come back when you upgrade.',
        })
      : ask
    return { tone: 'enforced', title, body: `${pausedSummaryText(intl, limits)} ${back}`, action }
  }
  const count = planLimitsIssueCount(limits)
  let body: string
  if (count > 0 && limits.canManageBilling) {
    body = intl.formatMessage(
      {
        id: 'admin.planLimits.fixOrUpgrade',
        defaultMessage:
          'Fix {count, plural, one {# issue} other {# issues}} by {date}, or upgrade to keep everything.',
      },
      { count, date }
    )
  } else {
    const first =
      count > 0
        ? intl.formatMessage(
            {
              id: 'admin.planLimits.fixBy',
              defaultMessage: 'Fix {count, plural, one {# issue} other {# issues}} by {date}.',
            },
            { count, date }
          )
        : intl.formatMessage(
            {
              id: 'admin.planLimits.featuresPause',
              defaultMessage: 'Some features pause after {date}.',
            },
            { date }
          )
    const then = limits.canManageBilling
      ? intl.formatMessage({
          id: 'admin.planLimits.upgradeToKeep',
          defaultMessage: 'Upgrade to keep everything.',
        })
      : ask
    body = `${first} ${then}`
  }
  return { tone: 'grace', title, body, action }
}

/** The sidebar line's two rows: the plan with what is left to fix, and the date. */
export function planLimitsQuietWords(
  intl: IntlShape,
  limits: Pick<PlanLimitsBannerLimits, 'planName' | 'phase'>,
  count: number,
  date: string
): { plan: string; when: string } {
  const plan = limits.planName
    ? intl.formatMessage(
        { id: 'admin.planLimits.quiet.plan', defaultMessage: '{plan} plan' },
        { plan: limits.planName }
      )
    : intl.formatMessage({ id: 'admin.planLimits.quiet.yourPlan', defaultMessage: 'Your plan' })
  return {
    plan:
      count > 0
        ? intl.formatMessage(
            {
              id: 'admin.planLimits.quiet.issues',
              defaultMessage: '{plan} · {count, plural, one {# issue} other {# issues}}',
            },
            { plan, count }
          )
        : plan,
    when:
      limits.phase === 'grace'
        ? intl.formatMessage(
            { id: 'admin.planLimits.quiet.fixBy', defaultMessage: 'Fix by {date}' },
            { date }
          )
        : intl.formatMessage(
            { id: 'admin.planLimits.quiet.pausedSince', defaultMessage: 'Paused since {date}' },
            { date }
          ),
  }
}
