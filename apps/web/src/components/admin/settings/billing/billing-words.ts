/**
 * The plan limits words in the teammate's language: each cap's name, what
 * happens to what is over it, and what a paid feature does when it pauses.
 * The English in `lib/shared/billing/plan-limits-copy` stays for the admin
 * banner and the server; plan names (Free, Pro and the like) are product
 * names and are passed in as written.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import { formatUsd } from '@/lib/shared/format-usd'
import {
  PLAN_NUMERIC_CAPS,
  type PlanCapKey,
  type PlanLostFeatureKey,
} from '@/lib/shared/billing/plan-downgrade'
import { planIncludesFeature, type PlanLimitsTense } from '@/lib/shared/billing/plan-limits-copy'
import type { PlanId } from '@/lib/server/domains/settings/cloud/cloud.types'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'
import type { PlanFeatureKey } from '@/lib/server/domains/plan-limits/plan-limits.features'

export type CapLabelKey = PlanCapKey | 'aiTokensPerMonth' | 'emailsPerMonth'

/** Short row names, as on the billing usage card. */
export function capLabel(intl: IntlShape, key: CapLabelKey): string {
  switch (key) {
    case 'maxBoards':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.boards',
        defaultMessage: 'Boards',
      })
    case 'maxPosts':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.posts',
        defaultMessage: 'Posts',
      })
    case 'maxTeamSeats':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.teamSeats',
        defaultMessage: 'Team seats',
      })
    case 'maxStatusComponents':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.statusComponents',
        defaultMessage: 'Status components',
      })
    case 'maxCustomRoles':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.customRoles',
        defaultMessage: 'Custom roles',
      })
    case 'maxSendingDomains':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.sendingDomains',
        defaultMessage: 'Sending domains',
      })
    case 'maxInboundEmailAddresses':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.inboundEmailAddresses',
        defaultMessage: 'Inbound email addresses',
      })
    case 'maxHelpCenterLocales':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.helpCenterLanguages',
        defaultMessage: 'Languages',
      })
    case 'maxStatusSubscribers':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.statusSubscribers',
        defaultMessage: 'Status subscribers',
      })
    case 'maxStatusMonitors':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.statusMonitors',
        defaultMessage: 'Checked monitors',
      })
    case 'aiTokensPerMonth':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.aiUsage',
        defaultMessage: 'AI usage',
      })
    case 'emailsPerMonth':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.cap.emails',
        defaultMessage: 'Emails',
      })
  }
}

/** A cap's name for a usage line the server labels: the known caps worded, any other as sent. */
export function usageLineLabel(intl: IntlShape, line: { key: string; label: string }): string {
  if (line.key === 'apiRequestsPerMonth') {
    return intl.formatMessage({
      id: 'admin.settings.workspace.billing.cap.apiRequests',
      defaultMessage: 'API requests',
    })
  }
  const known = capLabel(intl, line.key as CapLabelKey) as string | undefined
  return known ?? line.label.charAt(0).toUpperCase() + line.label.slice(1)
}

/** What happens to the excess of a cap: after `date` while in grace, now once enforced. */
export function capConsequenceText(
  intl: IntlShape,
  key: PlanCapKey,
  excess: number,
  tense: PlanLimitsTense,
  date: string,
  plan?: string | null
): string {
  const grace = tense === 'grace'
  const count = excess
  switch (key) {
    case 'maxBoards':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.boardsGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# board becomes} other {# boards become}} read-only. Their posts stay visible.',
            },
            { date, count }
          )
        : intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.boards',
              defaultMessage:
                '{count, plural, one {# board is} other {# boards are}} read-only. Their posts stay visible.',
            },
            { count }
          )
    case 'maxTeamSeats':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.seatsGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# teammate loses} other {# teammates lose}} admin access until a seat frees up.',
            },
            { date, count }
          )
        : intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.seats',
              defaultMessage:
                '{count, plural, one {# teammate has} other {# teammates have}} no admin access until a seat frees up.',
            },
            { count }
          )
    case 'maxStatusComponents':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.componentsGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# component is} other {# components are}} hidden from your status page.',
            },
            { date, count }
          )
        : intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.components',
              defaultMessage:
                '{count, plural, one {# component is} other {# components are}} hidden from your status page.',
            },
            { count }
          )
    case 'maxCustomRoles':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.rolesGrace',
              defaultMessage:
                'After {date}, custom roles are locked. People on them keep their access.',
            },
            { date }
          )
        : plan
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.billing.consequence.rolesPlan',
                defaultMessage:
                  'Custom roles are locked on the {plan} plan. People on them keep their access.',
              },
              { plan }
            )
          : intl.formatMessage({
              id: 'admin.settings.workspace.billing.consequence.roles',
              defaultMessage:
                'Custom roles are locked on this plan. People on them keep their access.',
            })
    case 'maxSendingDomains':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.domainsGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# sending domain pauses} other {# sending domains pause}}. Email goes from your default address.',
            },
            { date, count }
          )
        : plan
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.billing.consequence.domainsPlan',
                defaultMessage: 'Paused on the {plan} plan. Email goes from your default address.',
              },
              { plan }
            )
          : intl.formatMessage({
              id: 'admin.settings.workspace.billing.consequence.domains',
              defaultMessage: 'Paused on this plan. Email goes from your default address.',
            })
    case 'maxHelpCenterLocales':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.languagesGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# language is} other {# languages are}} locked. Published pages stay live.',
            },
            { date, count }
          )
        : plan
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.billing.consequence.languagesPlan',
                defaultMessage:
                  '{count, plural, one {# language is} other {# languages are}} locked on the {plan} plan. Published pages stay live.',
              },
              { count, plan }
            )
          : intl.formatMessage(
              {
                id: 'admin.settings.workspace.billing.consequence.languages',
                defaultMessage:
                  '{count, plural, one {# language is} other {# languages are}} locked on this plan. Published pages stay live.',
              },
              { count }
            )
    case 'maxPosts':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.consequence.posts',
        defaultMessage: 'New posts stop at the cap. Existing posts stay.',
      })
    case 'maxInboundEmailAddresses':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.consequence.inbound',
        defaultMessage: 'No new addresses. Existing ones keep working.',
      })
    case 'maxStatusSubscribers':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.consequence.subscribers',
        defaultMessage: 'New sign-ups stop at the cap. Existing subscribers keep getting updates.',
      })
    case 'maxStatusMonitors':
      return grace
        ? intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.monitorsGrace',
              defaultMessage:
                'After {date}, {count, plural, one {# checked monitor pauses. Its history stays.} other {# checked monitors pause. Their history stays.}}',
            },
            { date, count }
          )
        : intl.formatMessage(
            {
              id: 'admin.settings.workspace.billing.consequence.monitors',
              defaultMessage:
                '{count, plural, one {# checked monitor is paused. Its history stays.} other {# checked monitors are paused. Their history stays.}}',
            },
            { count }
          )
  }
}

/** The quiet note under an information row: nothing to fix, only new ones stop. */
export function infoRowNoteText(
  intl: IntlShape,
  row: { key: string; message: string; cap: number; skipped?: number }
): string {
  if (row.key === 'aiTokensPerMonth') {
    return intl.formatMessage({
      id: 'admin.settings.workspace.billing.info.aiUsedUp',
      defaultMessage: 'AI usage for this month is used up.',
    })
  }
  if (row.key === 'emailsPerMonth') {
    return intl.formatMessage(
      {
        id: 'admin.settings.workspace.billing.info.emailsUsedUp',
        defaultMessage:
          'Emails for this month are used up.{skipped, plural, =0 {} one { # update was not sent.} other { # updates were not sent.}}',
      },
      { skipped: row.skipped ?? 0 }
    )
  }
  if (row.key === 'maxPosts') return postsStopAt(intl, row.cap)
  if (row.key === 'maxStatusSubscribers') {
    return intl.formatMessage(
      {
        id: 'admin.settings.workspace.billing.info.subscribersStopAt',
        defaultMessage: 'New sign-ups stop at {cap}. Existing subscribers keep getting updates.',
      },
      { cap: intl.formatNumber(row.cap) }
    )
  }
  if (row.key === 'maxStatusMonitors') {
    return row.cap === 0
      ? intl.formatMessage({
          id: 'admin.settings.workspace.billing.info.monitorsNone',
          defaultMessage: 'Checks pause after 7 days. Monitors and their history stay.',
        })
      : intl.formatMessage(
          {
            id: 'admin.settings.workspace.billing.info.monitorsOver',
            defaultMessage:
              'Checks on monitors over {cap} pause after 7 days. Monitors and their history stay.',
          },
          { cap: intl.formatNumber(row.cap) }
        )
  }
  return capConsequenceText(intl, row.key as PlanCapKey, 0, 'enforced', '')
}

/** "New posts stop at 1,000. Existing posts stay.", as the usage card and the limits page say it. */
export function postsStopAt(intl: IntlShape, cap: number): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.billing.info.postsStopAt',
      defaultMessage: 'New posts stop at {cap}. Existing posts stay.',
    },
    { cap: intl.formatNumber(cap) }
  )
}

/** A paid feature's name on the Plan limits page; one this module does not know keeps the server's. */
export function featureName(intl: IntlShape, key: PlanFeatureKey, fallback: string): string {
  switch (key as string) {
    case 'customDomain':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.customDomain',
        defaultMessage: 'Custom domain',
      })
    case 'sso':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.sso',
        defaultMessage: 'Single sign-on',
      })
    case 'webhooks':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.webhooks',
        defaultMessage: 'Webhooks',
      })
    case 'workflows':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.workflows',
        defaultMessage: 'Workflows',
      })
    case 'integrations':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.integrations',
        defaultMessage: 'Integrations',
      })
    case 'customCss':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.customCss',
        defaultMessage: 'Custom CSS',
      })
    case 'aiAssistant':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.aiAssistant',
        defaultMessage: 'AI assistant',
      })
    case 'aiArticleTranslation':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.feature.aiArticleTranslation',
        defaultMessage: 'AI translation',
      })
    default:
      return fallback
  }
}

/**
 * The line under a paid feature's name: what pauses after the date, or that it is
 * paused on the plan. "Nothing is deleted" is said once for the page, not here.
 */
export function featureConsequenceText(
  intl: IntlShape,
  key: PlanFeatureKey,
  count: number,
  tense: PlanLimitsTense,
  plan?: string | null
): string {
  if (tense === 'enforced') {
    const values = { plan: plan ?? '', named: plan ? 'yes' : 'no' }
    switch (key as string) {
      case 'sso':
        return intl.formatMessage(
          {
            id: 'admin.settings.workspace.billing.featurePaused.sso',
            defaultMessage:
              '{named, select, yes {Paused on the {plan} plan.} other {Paused on this plan.}} Your team signs in with email links.',
          },
          values
        )
      case 'customDomain':
        return intl.formatMessage(
          {
            id: 'admin.settings.workspace.billing.featurePaused.customDomain',
            defaultMessage:
              '{named, select, yes {Paused on the {plan} plan.} other {Paused on this plan.}} Links go to your workspace address.',
          },
          values
        )
      case 'aiAssistant':
        return intl.formatMessage(
          {
            id: 'admin.settings.workspace.billing.featurePaused.aiAssistant',
            defaultMessage:
              '{named, select, yes {Paused on the {plan} plan.} other {Paused on this plan.}} New conversations go to your team.',
          },
          values
        )
      default:
        return intl.formatMessage(
          {
            id: 'admin.settings.workspace.billing.featurePaused.other',
            defaultMessage:
              '{named, select, yes {Paused on the {plan} plan.} other {Paused on this plan.}}',
          },
          values
        )
    }
  }
  switch (key as string) {
    case 'webhooks':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.featurePauses.webhooks',
          defaultMessage:
            'Deliveries to {count, plural, one {# endpoint} other {# endpoints}} pause.',
        },
        { count }
      )
    case 'workflows':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.featurePauses.workflows',
          defaultMessage:
            '{count, plural, one {# live workflow pauses.} other {# live workflows pause.}}',
        },
        { count }
      )
    case 'integrations':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.integrations',
        defaultMessage: 'Sync and notifications pause.',
      })
    case 'customDomain':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.customDomain',
        defaultMessage: 'Pauses. Links go to your workspace address.',
      })
    case 'customCss':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.customCss',
        defaultMessage: 'Pauses on your portal.',
      })
    case 'sso':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.sso',
        defaultMessage: 'Pauses. Your team signs in with email links.',
      })
    case 'aiAssistant':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.aiAssistant',
        defaultMessage: 'Pauses. New conversations go to your team.',
      })
    case 'aiArticleTranslation':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.aiArticleTranslation',
        defaultMessage: 'New translations pause. Published ones stay.',
      })
    default:
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.featurePauses.other',
        defaultMessage: 'Pauses.',
      })
  }
}

/** "Save $120/yr" for a plan whose annual price saves anything, else null. */
export function annualSavingsText(intl: IntlShape, cents: number): string | null {
  if (cents <= 0) return null
  return intl.formatMessage(
    { id: 'admin.settings.workspace.billing.saveYearly', defaultMessage: 'Save {amount}/yr' },
    { amount: formatUsd(cents, 0) }
  )
}

/** The short unit after a price: "mo", "yr" or "year". */
export function priceUnit(intl: IntlShape, unit: 'mo' | 'yr' | 'year'): string {
  switch (unit) {
    case 'mo':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.unit.mo',
        defaultMessage: 'mo',
      })
    case 'yr':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.unit.yr',
        defaultMessage: 'yr',
      })
    case 'year':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.unit.year',
        defaultMessage: 'year',
      })
  }
}

/** A subscription status as the plan card shows it; one this module does not know shows as sent. */
export function subscriptionStatusText(intl: IntlShape, status: string): string {
  switch (status) {
    case 'trialing':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.status.trial',
        defaultMessage: 'Trial',
      })
    case 'active':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.status.active',
        defaultMessage: 'Active',
      })
    case 'past_due':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.status.pastDue',
        defaultMessage: 'Payment overdue',
      })
    case 'canceled':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.status.canceled',
        defaultMessage: 'Cancelled',
      })
    case 'paused':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.status.paused',
        defaultMessage: 'Paused',
      })
    default:
      return status
  }
}

/** What `target` keeps of a cap the page lists: "Unlimited boards" or "Up to 3 boards". */
export function keepCapLine(intl: IntlShape, key: PlanCapKey, cap: number | null): string {
  const values = { cap: cap ?? 0, limited: cap === null ? 'no' : 'yes' }
  switch (key) {
    case 'maxBoards':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.boards',
          defaultMessage: '{limited, select, yes {Up to {cap} boards} other {Unlimited boards}}',
        },
        values
      )
    case 'maxPosts':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.posts',
          defaultMessage: '{limited, select, yes {Up to {cap} posts} other {Unlimited posts}}',
        },
        values
      )
    case 'maxTeamSeats':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.teamSeats',
          defaultMessage:
            '{limited, select, yes {Up to {cap} team seats} other {Unlimited team seats}}',
        },
        values
      )
    case 'maxStatusComponents':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.statusComponents',
          defaultMessage:
            '{limited, select, yes {Up to {cap} status components} other {Unlimited status components}}',
        },
        values
      )
    case 'maxCustomRoles':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.customRoles',
          defaultMessage:
            '{limited, select, yes {Up to {cap} custom roles} other {Unlimited custom roles}}',
        },
        values
      )
    case 'maxSendingDomains':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.sendingDomains',
          defaultMessage:
            '{limited, select, yes {Up to {cap} sending domains} other {Unlimited sending domains}}',
        },
        values
      )
    case 'maxInboundEmailAddresses':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.inboundEmailAddresses',
          defaultMessage:
            '{limited, select, yes {Up to {cap} inbound email addresses} other {Unlimited inbound email addresses}}',
        },
        values
      )
    case 'maxHelpCenterLocales':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.helpCenterLanguages',
          defaultMessage:
            '{limited, select, yes {Up to {cap} languages} other {Unlimited languages}}',
        },
        values
      )
    case 'maxStatusSubscribers':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.statusSubscribers',
          defaultMessage:
            '{limited, select, yes {Up to {cap} status subscribers} other {Unlimited status subscribers}}',
        },
        values
      )
    case 'maxStatusMonitors':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.billing.keep.statusMonitors',
          defaultMessage:
            '{limited, select, yes {Up to {cap} checked monitors} other {Unlimited checked monitors}}',
        },
        values
      )
  }
}

/**
 * What `target` keeps of the page, at most five short lines: its caps for every
 * row over (boards and posts read as one line when both are unlimited), then the
 * paused features it includes.
 */
export function keepEverythingText(
  intl: IntlShape,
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
    lines.push(
      intl.formatMessage({
        id: 'admin.settings.workspace.billing.keep.boardsAndPosts',
        defaultMessage: 'Unlimited boards and posts',
      })
    )
    keys.delete('maxBoards')
    keys.delete('maxPosts')
  }
  for (const key of Object.keys(caps) as PlanCapKey[]) {
    if (keys.has(key) && caps[key] !== 0) lines.push(keepCapLine(intl, key, caps[key]))
  }
  const features = limits.featureIssues
    .filter((feature) => planIncludesFeature(target, feature.key))
    .map((feature) => featureName(intl, feature.key, feature.label))
  if (features.length > 0) lines.push(joinFeatures(intl, features))
  return lines.slice(0, 5)
}

/** A billing refusal the checkout hands back by code, in the teammate's language. */
export function billingErrorText(intl: IntlShape, code: string): string {
  switch (code) {
    case 'seat_cap_exceeded':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.seatCapExceeded',
        defaultMessage: 'Remove extra members or choose Business.',
      })
    case 'over_free_limits':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.overFreeLimits',
        defaultMessage: 'Fix anything over the Free plan before you downgrade.',
      })
    case 'over_plan_limits':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.overPlanLimits',
        defaultMessage: 'Fix anything over the new plan before you downgrade.',
      })
    case 'already_on_plan':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.alreadyOnPlan',
        defaultMessage: 'You are already on this plan.',
      })
    case 'already_on_addon':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.alreadyOnAddon',
        defaultMessage: 'Branding removal is already on this workspace.',
      })
    case 'subscription_pending':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.subscriptionPending',
        defaultMessage: 'Your subscription is being set up. Refresh in a minute.',
      })
    case 'already_subscribed':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.alreadySubscribed',
        defaultMessage: 'This workspace already has a subscription.',
      })
    case 'legacy_change_pending':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.previousChange',
        defaultMessage:
          'A previous plan change is still pending. Contact support before you change plans.',
      })
    case 'billing_interval_conflict':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.keepPeriod',
        defaultMessage:
          'An add-on renews separately. Choose your current billing period to downgrade.',
      })
    case 'workspace_changed':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.workspaceChanged',
        defaultMessage:
          'Your subscription changed. Check your plan and renewal date before trying again.',
      })
    case 'not_on_addon':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.notOnAddon',
        defaultMessage: 'Branding removal is not on this workspace.',
      })
    case 'unavailable':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.unavailable',
        defaultMessage: 'That billing action is not available right now.',
      })
    case 'invalid':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.invalid',
        defaultMessage: 'That billing request was not valid. Try again from this page.',
      })
    case 'unauthorized':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.unauthorized',
        defaultMessage: 'Sign in again to manage billing.',
      })
    case 'forbidden':
    case 'not_teammate':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.forbidden',
        defaultMessage: 'You do not have permission to change billing.',
      })
    default:
      return intl.formatMessage({
        id: 'admin.settings.workspace.billing.error.temporarilyUnavailable',
        defaultMessage: 'Billing is temporarily unavailable. Try again in a moment.',
      })
  }
}

/** The flash after a checkout went through. */
export function checkoutSuccessText(
  intl: IntlShape,
  overview: { plan: string; trialActive: boolean; planName: string | null } | null | undefined
): { title: string; body: string } {
  const title = intl.formatMessage({
    id: 'admin.settings.workspace.billing.subscribedTitle',
    defaultMessage: "You're subscribed",
  })
  if (!overview || overview.plan === 'free' || overview.trialActive) {
    return {
      title,
      body: intl.formatMessage({
        id: 'admin.settings.workspace.billing.subscribedBody',
        defaultMessage: 'Your plan and invoices are on this page. You can change them any time.',
      }),
    }
  }
  return {
    title,
    body: intl.formatMessage(
      {
        id: 'admin.settings.workspace.billing.subscribedOnPlan',
        defaultMessage: "You're on {plan}. You can change this any time.",
      },
      { plan: overview.planName }
    ),
  }
}

/** "A, B and C" in English, as the page always read; each other language its own way. */
function joinFeatures(intl: IntlShape, items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (intl.locale.split('-')[0]!.toLowerCase() === 'en') {
    const [first, ...rest] = items
    const lowered = [
      first!,
      ...rest.map((item) =>
        /^[A-Z][a-z]/.test(item) ? item[0]!.toLowerCase() + item.slice(1) : item
      ),
    ]
    return `${lowered.slice(0, -1).join(', ')} and ${lowered[lowered.length - 1]}`
  }
  return intl.formatList(items, { type: 'conjunction' })
}

const LOST_FEATURES = defineMessages({
  customDomain: {
    id: 'admin.settings.workspace.billing.lost.customDomain',
    defaultMessage: 'Your custom domain pauses after 7 days. Links go to your workspace address.',
  },
  workflows: {
    id: 'admin.settings.workspace.billing.lost.workflows',
    defaultMessage: 'Live workflows pause after 7 days.',
  },
  sso: {
    id: 'admin.settings.workspace.billing.lost.sso',
    defaultMessage: 'Single sign-on pauses after 7 days. Your team signs in with email links.',
  },
  aiAssistant: {
    id: 'admin.settings.workspace.billing.lost.aiAssistant',
    defaultMessage: 'The AI assistant pauses after 7 days. AI insights pause now.',
  },
  aiTranslation: {
    id: 'admin.settings.workspace.billing.lost.aiTranslation',
    defaultMessage: 'AI translation pauses after 7 days. Published translations stay.',
  },
  webhooks: {
    id: 'admin.settings.workspace.billing.lost.webhooks',
    defaultMessage: 'Webhooks pause after 7 days.',
  },
  statusMonitors: {
    id: 'admin.settings.workspace.billing.lost.statusMonitors',
    defaultMessage: 'Checked monitors pause after 7 days. Their history stays.',
  },
  mcp: { id: 'admin.settings.workspace.billing.lost.mcp', defaultMessage: 'MCP access pauses.' },
  auditLog: {
    id: 'admin.settings.workspace.billing.lost.auditLog',
    defaultMessage: 'The audit log is hidden. New entries are still recorded.',
  },
} satisfies Record<PlanLostFeatureKey, MessageDescriptor>)

/** What a plan change pauses, one line per paid feature, by its key. */
export function lostFeatureText(intl: IntlShape, key: PlanLostFeatureKey): string {
  return intl.formatMessage(LOST_FEATURES[key])
}

/** The fix on an over-cap row: "Remove 3 boards", by the cap's key. */
export function removeActionText(intl: IntlShape, key: PlanCapKey, count: number): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.billing.removeAction',
      defaultMessage:
        '{key, select, maxBoards {Remove {count, plural, one {# board} other {# boards}}} maxPosts {Remove {count, plural, one {# post} other {# posts}}} maxTeamSeats {Remove {count, plural, one {# seat} other {# seats}}} maxStatusComponents {Remove {count, plural, one {# status component} other {# status components}}} maxCustomRoles {Remove {count, plural, one {# custom role} other {# custom roles}}} maxSendingDomains {Remove {count, plural, one {# sending domain} other {# sending domains}}} maxInboundEmailAddresses {Remove {count, plural, one {# inbound email address} other {# inbound email addresses}}} maxHelpCenterLocales {Remove {count, plural, one {# language} other {# languages}}} other {Remove {count, plural, one {# status subscriber} other {# status subscribers}}}}',
    },
    { key, count }
  )
}
