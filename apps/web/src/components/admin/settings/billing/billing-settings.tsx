import { errorText } from '@/lib/client/error-text'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { lazy, Suspense, useEffect, useState } from 'react'
import { skipToken, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useLoaderData } from '@tanstack/react-router'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/solid'
import type { BillingProjectionOverview } from '@/lib/server/domains/billing/projection-overview'
import type { BillingCatalogue, CustomerInvoice } from '@/lib/server/control-plane/client'
import { billingQueries } from '@/lib/client/queries/billing'
import { Badge } from '@/components/ui/badge'
import { Button, NewTabHint } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useFormatNumber } from '@/components/ui/format-number'
import { useLocalDateFormatter, type LocalDateFormatter } from '@/components/ui/local-date'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { cn } from '@/lib/shared/utils'
import { formatUsd } from '@/lib/shared/format-usd'
import { annualSavingsCents } from '@/lib/shared/billing/checkout-path'
import {
  annualSavingsText,
  postsStopAt,
  subscriptionStatusText,
  usageLineLabel,
} from '@/components/admin/settings/billing/billing-words'
import {
  billingPlanAction,
  catalogueTrialDays,
  catalogueTrialedPlanIds,
  type BillingPlanAction,
  type PaidPlanId,
  isPlanDowngrade,
  resumePeriod,
} from '@/lib/shared/billing/plan-action'
import { useCanChangePlan } from '@/lib/client/hooks/use-permission'
import { daysUntil } from '@/lib/shared/billing/trial-state'
import { planLimitsDateOptions, planLimitsDay } from '@/lib/shared/billing/plan-limits-copy'
import { checkoutPath } from '@/lib/shared/billing/checkout-path'
import { PLAN_LIMITS_PATH } from '@/lib/shared/billing/plan-limits-path'
import { SubscribeDialog } from './subscribe-dialog'
import { UsageMeter } from './usage-meter'
import { resumeState, useResumeSettling } from './use-resume-settling'
import { ScheduledDowngradeNotice } from './scheduled-downgrade'

const RESUME_REFETCH_MS = 3_000
import { TrialExpiredBilling } from './trial-expired-billing'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'

/** The downgrade dialog loads when it opens, so the page never ships the plan limits list. */
const PlanDowngradeDialog = lazy(() =>
  import('./free-downgrade-dialog').then((module) => ({ default: module.PlanDowngradeDialog }))
)

// Plan limits reach this page as data only (the admin loader's summary, kept
// fresh by the banner's query), never as code: the page imports nothing of
// theirs, so a workspace without plan billing ships nothing extra.

function isOver(limits: PlanLimitsPage | null | undefined): limits is PlanLimitsPage {
  return Boolean(limits?.enabled) && (limits?.phase === 'grace' || limits?.phase === 'enforced')
}

/** The summary the banner keeps fresh, else the one the admin loader read; null without plan billing. */
function usePlanLimits(): PlanLimitsPage | null {
  // The narrowed notice opens no Plan limits page, so this page links to none.
  const loaded = useLoaderData({
    from: '/admin',
    select: (data) =>
      data.planLimits && !('canViewPage' in data.planLimits) ? data.planLimits : null,
  })
  const live = useQuery<PlanLimitsPage | null>({
    queryKey: ['plan-limits', 'summary'],
    queryFn: skipToken,
  })
  return loaded ? (live.data ?? loaded) : null
}

/** Workspace-local presentation of the control-plane billing projection. */
export function BillingSettings(
  props: {
    justResumed?: boolean
    /** The resume did not reach the billing state in time; the page stops saying it did. */
    onResumeUnconfirmed?: () => void
  } = {}
) {
  const [settlingRefetch, setSettlingRefetch] = useState(props.justResumed === true)
  const { data: overview, refetch } = useSuspenseQuery({
    ...billingQueries.overview(),
    // After a resume, poll until the plan's end clears or the wait runs out.
    refetchInterval: settlingRefetch ? RESUME_REFETCH_MS : false,
  })
  const { settling, unconfirmed } = useResumeSettling(
    props.justResumed === true,
    resumeState(overview),
    refetch
  )
  if (settlingRefetch !== settling) setSettlingRefetch(settling)
  const { onResumeUnconfirmed } = props
  useEffect(() => {
    if (unconfirmed) onResumeUnconfirmed?.()
  }, [unconfirmed, onResumeUnconfirmed])
  const catalogue = useQuery(billingQueries.catalogue())
  const invoices = useQuery(billingQueries.invoices())
  const usage = useQuery(billingQueries.usage())
  const limits = usePlanLimits()
  const canChangePlan = useCanChangePlan()
  if (!overview) return null
  return (
    <BillingPlansView
      overview={overview}
      catalogue={catalogue.data ?? null}
      catalogueError={catalogue.error ? errorText(catalogue.error, '') : null}
      invoices={invoices.data ?? []}
      invoicesError={invoices.error ? errorText(invoices.error, '') : null}
      usage={usage.data ?? []}
      limits={limits}
      canChangePlan={canChangePlan}
      justResumed={settling}
    />
  )
}

export function BillingPlansView(props: {
  overview: BillingProjectionOverview
  catalogue: BillingCatalogue | null
  catalogueError: string | null
  invoices: CustomerInvoice[]
  invoicesError: string | null
  usage?: Array<{ key: string; label: string; used: number; limit: number | null }>
  /** The plan limits state; rows over a cap link to the Plan limits page. */
  limits?: PlanLimitsPage | null
  /** Whether the viewer can change the plan; a plan set to end offers Resume only then. */
  canChangePlan?: boolean
  /** A resume just returned; the plan shows as current until the new billing state arrives. */
  justResumed?: boolean
}) {
  const intl = useIntl()
  const [period, setPeriod] = useState<'monthly' | 'annual'>('annual')
  const [subscribePlanId, setSubscribePlanId] = useState<PaidPlanId | null>(null)
  const { overview, catalogue } = props

  const subscribePlan = catalogue?.plans.find((plan) => plan.id === subscribePlanId)
  const trialDays = catalogueTrialDays(catalogue)
  const trialedPlanIds = catalogueTrialedPlanIds(catalogue)
  const currentPeriod = props.justResumed
    ? null
    : resumePeriod(catalogue, props.canChangePlan === true)
  const savingsPlan =
    catalogue?.plans.find((plan) => plan.recommended) ??
    catalogue?.plans.find((plan) => plan.id !== 'free') ??
    null

  if (overview.trialEnded) {
    return (
      <TrialExpiredBilling
        overview={overview}
        catalogue={catalogue}
        catalogueError={props.catalogueError}
        limits={props.limits}
      />
    )
  }

  return (
    <div className="space-y-6">
      <CurrentPlanCard
        overview={overview}
        catalogue={catalogue}
        onSubscribe={setSubscribePlanId}
        overLimits={isOver(props.limits)}
        canChangePlan={props.canChangePlan === true}
      />

      <UsageCard overview={overview} usage={props.usage ?? []} limits={props.limits} />

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.plans"
                defaultMessage="Plans"
              />
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.movingUp"
                defaultMessage={
                  'Moving up applies now, billed pro-rata. Moving to a lower plan waits until the end of the current period. You can try each paid plan once for {days} days.'
                }
                values={{ days: trialDays }}
              />
            </p>
          </div>
          <PeriodToggle
            value={period}
            savingsLabel={
              savingsPlan ? annualSavingsText(intl, annualSavingsCents(savingsPlan)) : null
            }
            onChange={setPeriod}
          />
        </div>

        {props.catalogueError && (
          <p role="alert" className="text-[13px] text-destructive">
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.couldNotLoadPlans"
              defaultMessage={'Couldn’t load plans. {error}'}
              values={{ error: props.catalogueError }}
            />
          </p>
        )}

        {catalogue && (
          <div
            data-settings-card=""
            className="grid grid-cols-1 overflow-hidden rounded-xl border bg-card sm:grid-cols-2 xl:grid-cols-4"
          >
            {catalogue.plans.map((plan, index) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                period={period}
                trialDays={trialDays}
                action={billingPlanAction(
                  plan.id,
                  overview,
                  trialedPlanIds,
                  currentPeriod,
                  Boolean(catalogue.scheduledDowngrade)
                )}
                trialActive={overview.trialActive && overview.plan === plan.id}
                index={index}
                subscribeIsContinuation={Boolean(overview.trialActive || overview.trialEnded)}
                onSubscribe={setSubscribePlanId}
                currentPlanId={overview.plan}
              />
            ))}
          </div>
        )}
      </section>

      <AddOnsCard
        catalogue={catalogue}
        period={period}
        hideBranding={overview.hideBranding}
        canPurchase={
          !catalogue?.scheduledDowngrade && (overview.canUpgrade || overview.canManageBilling)
        }
      />

      <section className="space-y-3">
        <h2 className="text-base font-semibold">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.previousInvoices"
            defaultMessage="Previous invoices"
          />
        </h2>
        {props.invoicesError ? (
          <p role="alert" className="text-[13px] text-destructive">
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.couldNotLoadInvoices"
              defaultMessage={'Couldn’t load invoices. {error}'}
              values={{ error: props.invoicesError }}
            />
          </p>
        ) : props.invoices.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.noInvoices"
              defaultMessage="No invoices yet."
            />
          </p>
        ) : (
          <InvoiceList invoices={props.invoices} />
        )}
      </section>

      {subscribePlan && subscribePlan.id !== 'free' ? (
        <SubscribeDialog
          open
          plan={subscribePlan}
          endsTrial={Boolean(overview.trialActive || overview.trialEnded)}
          period={period}
          onOpenChange={(open) => {
            if (!open) setSubscribePlanId(null)
          }}
        />
      ) : null}
    </div>
  )
}

function CurrentPlanCard(props: {
  overview: BillingProjectionOverview
  catalogue: BillingCatalogue | null
  onSubscribe: (planId: PaidPlanId) => void
  overLimits?: boolean
  canChangePlan?: boolean
}) {
  const intl = useIntl()
  const { overview, catalogue } = props
  const format = useLocalDateFormatter()
  const trialPlanName =
    overview.trialPlanName && overview.trialPlanName !== 'Free' ? overview.trialPlanName : null
  const subscribePlanId = overview.trialPlanId ?? (overview.plan !== 'free' ? overview.plan : null)
  const canSubscribe = Boolean(
    overview.canUpgrade &&
    subscribePlanId &&
    (overview.trialActive || overview.trialEnded) &&
    catalogue?.plans.some((entry) => entry.id === subscribePlanId)
  )
  // canSubscribe requires this catalogue entry, so the button always names a plan.
  const subscribePlanName =
    catalogue?.plans.find((entry) => entry.id === subscribePlanId)?.name ?? trialPlanName
  const daysLeft =
    overview.trialActive && overview.trialExpiresAt ? daysUntil(overview.trialExpiresAt) : null
  const statusLabel = overview.trialActive
    ? subscriptionStatusText(intl, 'trialing')
    : overview.trialEnded
      ? intl.formatMessage({
          id: 'admin.settings.workspace.billingSettings.trialEnded',
          defaultMessage: 'Trial ended',
        })
      : overview.status
        ? subscriptionStatusText(intl, overview.status)
        : null
  let renewal: string | null = null
  if (overview.trialActive && overview.trialExpiresAt) {
    renewal = intl.formatMessage(
      {
        id: 'admin.settings.workspace.billingSettings.trialEnds',
        defaultMessage:
          '{left, select, today {Trial ends {date} (ends today)} unknown {Trial ends {date}} other {Trial ends {date} ({days, plural, one {# day} other {# days}} left)}}',
      },
      {
        date: formatDate(format, overview.trialExpiresAt),
        left: daysLeft === null ? 'unknown' : daysLeft === 0 ? 'today' : 'some',
        days: daysLeft ?? 0,
      }
    )
  } else if (overview.trialEnded && overview.trialExpiresAt) {
    renewal = intl.formatMessage(
      {
        id: 'admin.settings.workspace.billingSettings.trialEndedOn',
        defaultMessage:
          '{named, select, yes {Your {plan} trial ended {date}.} other {Your trial ended {date}.}} Everything you built is still here.',
      },
      {
        named: trialPlanName ? 'yes' : 'no',
        plan: trialPlanName ?? '',
        date: formatDate(format, overview.trialExpiresAt),
      }
    )
  } else if (overview.cancellationAt) {
    renewal = intl.formatMessage(
      {
        id: 'admin.settings.workspace.billingSettings.paidThrough',
        defaultMessage: 'Paid through {date}',
      },
      { date: formatDate(format, overview.cancellationAt) }
    )
  } else if (overview.renewalAt && !catalogue?.scheduledDowngrade) {
    renewal = intl.formatMessage(
      { id: 'admin.settings.workspace.billingSettings.renews', defaultMessage: 'Renews {date}' },
      { date: formatDate(format, overview.renewalAt) }
    )
  }
  return (
    <section data-settings-card="" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-col gap-3 px-6 py-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">{overview.planName}</h2>
            {statusLabel ? (
              <Badge size="sm" variant="secondary">
                {statusLabel}
              </Badge>
            ) : null}
            {props.overLimits ? (
              <Badge size="sm" variant="destructive">
                <FormattedMessage
                  id="admin.settings.workspace.billingSettings.overLimits"
                  defaultMessage="Over limits"
                />
              </Badge>
            ) : null}
          </div>
          {renewal ? <p className="text-[13px] text-muted-foreground">{renewal}</p> : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
          {props.overLimits ? (
            <Button size="sm" variant="outline" asChild>
              <a href={PLAN_LIMITS_PATH}>
                <FormattedMessage
                  id="admin.settings.workspace.billingSettings.seePlanLimits"
                  defaultMessage="See plan limits"
                />
              </a>
            </Button>
          ) : null}
          {canSubscribe && subscribePlanId ? (
            <Button size="sm" type="button" onClick={() => props.onSubscribe(subscribePlanId)}>
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.upgradeTo"
                defaultMessage={'Upgrade to {plan}'}
                values={{ plan: subscribePlanName }}
              />
            </Button>
          ) : null}
          {overview.canManageBilling && props.canChangePlan ? (
            <>
              <PortalButton
                flow="card"
                label={intl.formatMessage({
                  id: 'admin.settings.workspace.billingSettings.updatePaymentMethod',
                  defaultMessage: 'Update payment method',
                })}
              />
              <PortalButton
                flow="details"
                label={intl.formatMessage({
                  id: 'admin.settings.workspace.billingSettings.updateBillingDetails',
                  defaultMessage: 'Update billing details',
                })}
              />
            </>
          ) : null}
        </div>
      </div>
      {catalogue?.scheduledDowngrade ? (
        <ScheduledDowngradeNotice
          key={catalogue.scheduledDowngrade.revision}
          catalogue={catalogue}
          currentName={overview.planName}
          canManage={overview.canManageBilling && props.canChangePlan === true}
        />
      ) : null}
      {overview.trialActive ? (
        <TrialSeatsRow overview={overview} />
      ) : overview.trialEnded ? (
        <EndedSeatsRow overview={overview} />
      ) : null}
    </section>
  )
}

function TrialSeatsRow(props: { overview: BillingProjectionOverview }) {
  const intl = useIntl()
  const seats = props.overview.seats
  const used = seats?.used ?? 0
  const cap = seats?.limit
  const planName = props.overview.planName
  const included = intl.formatMessage(
    {
      id: 'admin.settings.workspace.billingSettings.trialSeatsIncluded',
      defaultMessage:
        '{kind, select, unlimited {Unlimited seats included with {plan}} capped {{used} of {cap} seats included with {plan}} other {{used, plural, one {# seat} other {# seats}} included with {plan}}}',
    },
    {
      kind: cap === null ? 'unlimited' : typeof cap === 'number' ? 'capped' : 'counted',
      used,
      cap: cap ?? 0,
      plan: planName,
    }
  )
  return (
    <div className="border-t border-border/50 px-6 py-5">
      <p className="text-[13px] text-muted-foreground">{included}</p>
    </div>
  )
}

function EndedSeatsRow(props: { overview: BillingProjectionOverview }) {
  const seats = props.overview.seats
  const used = seats?.used ?? 0
  const cap = 1
  return (
    <div className="flex flex-col gap-2.5 border-t border-border/50 px-6 py-5">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[13px] font-medium">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.teamSeats"
            defaultMessage="Team seats"
          />
        </div>
        <div className="font-mono text-[12px] text-muted-foreground tabular-nums">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.seatsUsed"
            defaultMessage={'{used} of {cap} used'}
            values={{ used, cap }}
          />
        </div>
      </div>
      <Progress value={used} max={cap} />
      <p className="text-[12px] text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.everyoneKeepsAccessNew"
          defaultMessage="Everyone keeps access. New invites pause until you continue with a paid plan."
        />
      </p>
    </div>
  )
}

/** Not generic usage rows: the seat cap is a plan limit, and AI tokens have their own meter. */
const USAGE_CARD_SKIP = new Set(['maxTeamSeats', 'aiTokensPerMonth'])

function usageMeterDescription(intl: IntlShape, key: string): string | undefined {
  switch (key) {
    case 'emailsPerMonth':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descEmails',
        defaultMessage: 'Changelog and status-page mail this month.',
      })
    case 'apiRequestsPerMonth':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descApi',
        defaultMessage: 'REST API calls this month.',
      })
    case 'maxStatusComponents':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descComponents',
        defaultMessage: 'Active components on the status page.',
      })
    case 'maxStatusMonitors':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descMonitors',
        defaultMessage: 'Monitors checked automatically, hidden ones included.',
      })
    case 'maxCustomRoles':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descRoles',
        defaultMessage: 'Roles beyond Owner, Admin, and Member.',
      })
    case 'maxSendingDomains':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descDomains',
        defaultMessage: 'Configured sending domains, including pending ones.',
      })
    case 'maxBoards':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descBoards',
        defaultMessage: 'Public and private boards.',
      })
    case 'maxPosts':
      return intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.descPosts',
        defaultMessage: 'Feedback posts across all boards.',
      })
    default:
      return undefined
  }
}

function UsageCard(props: {
  overview: BillingProjectionOverview
  usage: Array<{ key: string; label: string; used: number; limit: number | null }>
  limits?: PlanLimitsPage | null
}) {
  const format = useLocalDateFormatter()
  const intl = useIntl()
  const emails = props.usage.find((line) => line.key === 'emailsPerMonth')
  const api = props.usage.find((line) => line.key === 'apiRequestsPerMonth')
  // With plan limits on, a cap that needs a fix links to the Plan limits page,
  // and a cap that is over without needing one (posts) says what stops.
  const over = isOver(props.limits) ? props.limits : null
  const overKeys = new Set<string>(over?.issues.map((issue) => issue.key) ?? [])
  const infoKeys = new Set<string>(
    props.limits?.enabled ? props.limits.infoRows.map((row) => row.key) : []
  )
  const fixByDay =
    over?.phase === 'grace' && over.deadlineDay ? planLimitsDay(over.deadlineDay) : null
  const fixBy = fixByDay
    ? format(
        fixByDay,
        planLimitsDateOptions(fixByDay, { day: 'numeric', month: 'short', timeZone: 'UTC' })
      )
    : null
  const inventory = props.usage.filter(
    (line) =>
      line.limit != null &&
      (!USAGE_CARD_SKIP.has(line.key) || overKeys.has(line.key)) &&
      line.key !== 'emailsPerMonth' &&
      line.key !== 'apiRequestsPerMonth'
  )
  const formatNumber = useFormatNumber()
  const ai = props.overview.ai
  const hasAi = ai != null && ai.includedCents > 0
  const hasEmails = emails != null && emails.limit != null
  const hasApi = api != null && api.limit != null
  if (!hasAi && !hasEmails && !hasApi && inventory.length === 0) return null

  const reset = nextMonthResetLabel(format)
  // A trial's AI allowance runs to the trial end, not the calendar month.
  const aiReset = ai?.resetsAt
    ? intl.formatMessage(
        { id: 'admin.billing.aiResets', defaultMessage: 'Resets {date}' },
        { date: format(new Date(ai.resetsAt), { month: 'short', day: 'numeric' }) }
      )
    : null
  const aiCap = ai ? ai.includedCents : 0
  const aiUsed = ai ? Math.min(ai.usedCents, aiCap) : 0
  const aiPercent = aiCap > 0 ? Math.min(100, Math.round((aiUsed / aiCap) * 100)) : 0
  const hasMonthly = (hasAi && !aiReset) || hasEmails || hasApi

  return (
    <section data-settings-card="" className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center justify-between border-b border-border/50 px-6 py-4">
        <h2 className="text-base font-semibold">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.usage"
            defaultMessage="Usage"
          />
        </h2>
        {hasMonthly ? (
          <div className="text-[12px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.metersReset"
              defaultMessage={'Monthly meters reset {date}'}
              values={{ date: reset }}
            />
          </div>
        ) : null}
      </div>
      <div className="divide-y divide-border/50">
        {hasAi && ai ? (
          <div className="px-6 py-4">
            <UsageMeter
              label={intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.aiUsage',
                defaultMessage: 'AI usage',
              })}
              description={[
                intl.formatMessage({
                  id: 'admin.settings.workspace.billingSettings.aiIncluded',
                  defaultMessage: 'Included usage this period.',
                }),
                aiReset,
              ]
                .filter(Boolean)
                .join(' ')}
              valueText={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.billingSettings.aiPercent',
                  defaultMessage: '{percent}% used this period',
                },
                { percent: aiPercent }
              )}
              used={aiUsed}
              limit={aiCap}
            />
          </div>
        ) : null}
        {hasEmails && emails && emails.limit != null ? (
          <div className="px-6 py-4">
            <UsageMeter
              label={intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.emails',
                defaultMessage: 'Emails',
              })}
              description={usageMeterDescription(intl, 'emailsPerMonth')}
              valueText={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.billingSettings.usedOf',
                  defaultMessage: '{used} of {limit}',
                },
                {
                  used: formatNumber(emails.used),
                  limit: formatNumber(emails.limit),
                }
              )}
              used={emails.used}
              limit={emails.limit}
              note={emails.used >= emails.limit ? <EmailsPausedNotice resetsOn={reset} /> : null}
            />
          </div>
        ) : null}
        {hasApi && api && api.limit != null ? (
          <div className="px-6 py-4">
            <UsageMeter
              label={intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.apiRequests',
                defaultMessage: 'API requests',
              })}
              description={usageMeterDescription(intl, 'apiRequestsPerMonth')}
              valueText={intl.formatMessage(
                {
                  id: 'admin.settings.workspace.billingSettings.usedOf',
                  defaultMessage: '{used} of {limit}',
                },
                {
                  used: formatNumber(api.used),
                  limit: formatNumber(api.limit),
                }
              )}
              used={api.used}
              limit={api.limit}
            />
          </div>
        ) : null}
        {inventory.map((line) =>
          line.limit != null ? (
            <div key={line.key} className="px-6 py-4">
              <UsageMeter
                label={usageLineLabel(intl, line)}
                description={
                  infoKeys.has(line.key) && line.key === 'maxPosts'
                    ? postsStopAt(intl, line.limit)
                    : usageMeterDescription(intl, line.key)
                }
                valueText={
                  overKeys.has(line.key) && fixBy
                    ? intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.billingSettings.usedOfFixBy',
                          defaultMessage: '{used} of {limit} · fix by {date}',
                        },
                        {
                          used: formatNumber(line.used),
                          limit: formatNumber(line.limit),
                          date: fixBy,
                        }
                      )
                    : intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.billingSettings.usedOf',
                          defaultMessage: '{used} of {limit}',
                        },
                        {
                          used: formatNumber(line.used),
                          limit: formatNumber(line.limit),
                        }
                      )
                }
                used={line.used}
                limit={line.limit}
                href={overKeys.has(line.key) ? PLAN_LIMITS_PATH : undefined}
                tone={
                  overKeys.has(line.key)
                    ? 'over'
                    : infoKeys.has(line.key) && line.key === 'maxPosts'
                      ? 'muted'
                      : undefined
                }
                badge={
                  overKeys.has(line.key) ? (
                    <Badge size="sm" variant="destructive">
                      <FormattedMessage
                        id="admin.settings.workspace.billingSettings.overLimit"
                        defaultMessage="Over limit"
                      />
                    </Badge>
                  ) : null
                }
              />
            </div>
          ) : null
        )}
      </div>
    </section>
  )
}

/** The line under the emails meter once the month's allowance is used up. */
export function EmailsPausedNotice(props: { resetsOn: string | null }) {
  const intl = useIntl()
  const text = props.resetsOn
    ? intl.formatMessage(
        {
          id: 'admin.billing.emailsPausedUntilResetDate',
          defaultMessage:
            'Changelog and status page emails are paused until your allowance resets on {date}. Sign-in and support emails still send.',
        },
        { date: props.resetsOn }
      )
    : intl.formatMessage({
        id: 'admin.billing.emailsPausedUntilReset',
        defaultMessage:
          'Changelog and status page emails are paused until your allowance resets. Sign-in and support emails still send.',
      })
  return <>{text}</>
}

function AddOnsCard(props: {
  catalogue: BillingCatalogue | null
  period: 'monthly' | 'annual'
  hideBranding: boolean
  canPurchase: boolean
}) {
  const branding = props.catalogue?.brandingRemoval
  if (!branding) return null
  const price =
    props.period === 'annual'
      ? `${formatUsd(branding.annualCents, 0)}/yr`
      : `${formatUsd(branding.monthlyCents, 0)}/mo`
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold">
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.addOns"
          defaultMessage="Add-ons"
        />
      </h2>
      <div data-settings-card="" className="overflow-hidden rounded-xl border bg-card">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[13px] font-medium">
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.removeQuackbackBranding"
                defaultMessage="Remove Quackback branding"
              />
            </div>
            <div className="text-[12px] text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.hideBranding"
                defaultMessage={
                  'Hide "Powered by Quackback" and the Quackback logo on the portal, widget, and emails. {price}.'
                }
                values={{ price }}
              />
            </div>
          </div>
          {props.hideBranding ? (
            <form method="post" action="/api/billing/session">
              <input type="hidden" name="action" value="branding-remove" />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={Boolean(props.catalogue?.scheduledDowngrade)}
              >
                <FormattedMessage
                  id="admin.settings.workspace.billingSettings.remove"
                  defaultMessage="Remove"
                />
              </Button>
            </form>
          ) : props.canPurchase ? (
            <form method="post" action="/api/billing/session">
              <input type="hidden" name="action" value="branding" />
              <input type="hidden" name="billingPeriod" value={props.period} />
              <Button type="submit" size="sm" variant="outline">
                <FormattedMessage
                  id="admin.settings.workspace.billingSettings.add"
                  defaultMessage="Add"
                />
              </Button>
            </form>
          ) : (
            <Button type="button" size="sm" variant="outline" disabled>
              <FormattedMessage
                id="admin.settings.workspace.billingSettings.add2"
                defaultMessage="Add"
              />
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}

/** The calendar-month meters reset at 00:00 UTC on the 1st, so name that day in UTC. */
function nextMonthResetLabel(format: LocalDateFormatter): string {
  const now = new Date()
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  return format(reset, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function PlanCard(props: {
  plan: BillingCatalogue['plans'][number]
  period: 'monthly' | 'annual'
  trialDays: number
  action: BillingPlanAction
  trialActive: boolean
  index: number
  subscribeIsContinuation: boolean
  onSubscribe: (planId: PaidPlanId) => void
  currentPlanId?: string | null
}) {
  const intl = useIntl()
  const { plan, action } = props
  // A plan being resumed shows what it renews at, not the comparison toggle.
  const period = action.kind === 'resume' ? action.period : props.period
  const isAnnual = period === 'annual'
  const monthlyCents = isAnnual ? Math.round(plan.priceYearlyCents / 12) : plan.priceMonthlyCents
  const unit = '/mo'
  const current = action.kind === 'current' || action.kind === 'resume'

  return (
    <article
      className={cn(
        'flex flex-col p-5',
        props.index > 0 && 'border-t border-border/50 sm:border-t-0',
        props.index % 2 === 1 && 'sm:border-s sm:border-border/50',
        props.index > 0 && 'xl:border-s xl:border-border/50',
        current && 'bg-muted/30 ring-1 ring-inset ring-foreground/15',
        plan.recommended && !current && 'bg-primary/5'
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-sm font-semibold">{plan.name}</h3>
            {props.trialActive ? (
              <Badge size="sm" variant="secondary">
                <FormattedMessage
                  id="admin.settings.workspace.billingSettings.trial"
                  defaultMessage="Trial"
                />
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{plan.bestFor}</p>
          <a
            href="https://quackback.io/pricing"
            target="_blank"
            rel="noreferrer"
            className={`${INLINE_LINK} mt-1 inline-flex items-center gap-1 text-[13px]`}
          >
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.viewCompareFeatures"
              defaultMessage="View & compare features"
            />
            <NewTabHint />
          </a>
        </div>
        <p className="shrink-0 text-end">
          <span className="text-lg font-semibold tracking-tight tabular-nums">
            {formatUsd(monthlyCents, 0)}
          </span>
          <span className="block text-[12px] text-muted-foreground">{unit}</span>
        </p>
      </div>
      {plan.id !== 'free' && (
        <p className="mt-1 text-[12px] text-muted-foreground">
          {isAnnual
            ? intl.formatMessage(
                {
                  id: 'admin.settings.workspace.billingSettings.billedYearly',
                  defaultMessage: '{price} billed yearly',
                },
                { price: formatUsd(plan.priceYearlyCents, 0) }
              )
            : intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.billedMonthly',
                defaultMessage: 'billed monthly',
              })}
        </p>
      )}
      <div className="mt-5">
        <PlanActionButton
          action={action}
          planName={plan.name}
          trialDays={props.trialDays}
          period={period}
          subscribeIsContinuation={props.subscribeIsContinuation}
          onSubscribe={props.onSubscribe}
          currentPlanId={props.currentPlanId}
        />
      </div>
    </article>
  )
}

function PlanActionButton(props: {
  action: BillingPlanAction
  planName: string
  trialDays: number
  period: 'monthly' | 'annual'
  subscribeIsContinuation: boolean
  onSubscribe: (planId: PaidPlanId) => void
  currentPlanId?: string | null
}) {
  const intl = useIntl()
  const { action } = props
  if (action.kind === 'resume') {
    return <ResumeButton planId={action.planId} period={action.period} endsAt={action.endsAt} />
  }
  if (action.kind === 'current') {
    return (
      <Button size="sm" variant="outline" className="w-full" disabled>
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.currentPlan"
          defaultMessage="Current plan"
        />
      </Button>
    )
  }
  if (action.kind === 'unavailable') {
    return (
      <Button size="sm" variant="outline" className="w-full" disabled>
        {props.planName === 'Free'
          ? intl.formatMessage({
              id: 'admin.settings.workspace.billingSettings.downgradeToFree',
              defaultMessage: 'Downgrade to Free',
            })
          : intl.formatMessage(
              {
                id: 'admin.settings.workspace.billingSettings.upgradeTo',
                defaultMessage: 'Upgrade to {plan}',
              },
              { plan: props.planName }
            )}
      </Button>
    )
  }
  if (action.kind === 'trial') {
    return (
      <TrialButton planId={action.planId} planName={props.planName} trialDays={props.trialDays} />
    )
  }
  if (action.kind === 'downgrade') {
    return <DowngradeButton planId={action.planId} planName={props.planName} />
  }
  if (action.kind === 'subscribe') {
    return (
      <Button
        size="sm"
        type="button"
        className="w-full"
        variant="outline"
        onClick={() => props.onSubscribe(action.planId)}
      >
        {/* Paying after a trial upgrades from the trial, whichever plan was trialed. */}
        {!props.subscribeIsContinuation &&
        props.currentPlanId &&
        isPlanDowngrade(props.currentPlanId, action.planId)
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.billingSettings.downgradeTo',
                defaultMessage: 'Downgrade to {plan}',
              },
              { plan: props.planName }
            )
          : intl.formatMessage(
              {
                id: 'admin.settings.workspace.billingSettings.upgradeTo',
                defaultMessage: 'Upgrade to {plan}',
              },
              { plan: props.planName }
            )}
      </Button>
    )
  }
  return (
    <Button size="sm" className="w-full" variant="outline" asChild>
      <a
        href={checkoutPath({
          plan: action.planId,
          period: props.period,
        })}
      >
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.upgradeTo"
          defaultMessage={'Upgrade to {plan}'}
          values={{ plan: props.planName }}
        />
      </a>
    </Button>
  )
}

/** Choosing the current plan again on its own period keeps a plan that is set to end. */
function ResumeButton(props: { planId: PaidPlanId; period: 'monthly' | 'annual'; endsAt: string }) {
  const format = useLocalDateFormatter()
  return (
    <form method="post" action="/api/billing/session" className="space-y-1.5">
      <input type="hidden" name="action" value="checkout" />
      <input type="hidden" name="planId" value={props.planId} />
      <input type="hidden" name="billingPeriod" value={props.period} />
      <input type="hidden" name="intent" value="resume" />
      <input type="hidden" name="endsAt" value={props.endsAt} />
      <Button size="sm" type="submit" className="w-full">
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.resumePlan"
          defaultMessage="Resume plan"
        />
      </Button>
      <p className="text-center text-[12px] text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.endsOn"
          defaultMessage="Ends {date}"
          values={{ date: formatDate(format, props.endsAt) }}
        />
      </p>
    </form>
  )
}

function TrialButton(props: { planId: PaidPlanId; planName: string; trialDays: number }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => setOpen(true)}
      >
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.startTrial"
          defaultMessage={'Start {days}-day trial'}
          values={{ days: props.trialDays }}
        />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={intl.formatMessage(
          {
            id: 'admin.settings.workspace.billingSettings.tryTitle',
            defaultMessage: 'Try {plan} for {days} days?',
          },
          { plan: props.planName, days: props.trialDays }
        )}
        description={intl.formatMessage(
          {
            id: 'admin.settings.workspace.billingSettings.tryDescription',
            defaultMessage:
              'You’ll have {plan} for {days} days. When it ends you continue on Free with everything you have built. Each paid plan can be tried once.',
          },
          {
            plan: props.planName,
            days: props.trialDays,
          }
        )}
        confirmLabel={intl.formatMessage(
          {
            id: 'admin.settings.workspace.billingSettings.startPlanTrial',
            defaultMessage: 'Start {plan} trial',
          },
          { plan: props.planName }
        )}
        onConfirm={() => {
          const form = document.getElementById(`trial-${props.planId}`) as HTMLFormElement | null
          form?.requestSubmit()
        }}
      />
      <form
        id={`trial-${props.planId}`}
        method="post"
        action="/api/billing/trial"
        className="hidden"
      >
        <input type="hidden" name="planId" value={props.planId} />
      </form>
    </>
  )
}

function DowngradeButton(props: { planId: string; planName: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        className="w-full"
        onClick={() => setOpen(true)}
      >
        <FormattedMessage
          id="admin.settings.workspace.billingSettings.downgradeTo"
          defaultMessage={'Downgrade to {plan}'}
          values={{ plan: props.planName }}
        />
      </Button>
      {open ? (
        <Suspense fallback={null}>
          <PlanDowngradeDialog
            open
            onOpenChange={setOpen}
            planId={props.planId}
            planName={props.planName}
          />
        </Suspense>
      ) : null}
    </>
  )
}

function PeriodToggle(props: {
  value: 'monthly' | 'annual'
  savingsLabel: string | null
  onChange: (next: 'monthly' | 'annual') => void
}) {
  const intl = useIntl()
  return (
    <div
      role="radiogroup"
      aria-label={intl.formatMessage({
        id: 'admin.settings.workspace.billingSettings.billingPeriod',
        defaultMessage: 'Billing period',
      })}
      className="inline-flex items-center rounded-full border border-border/50 bg-muted/30 p-0.5"
    >
      {(['annual', 'monthly'] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={props.value === option}
          onClick={() => props.onChange(option)}
          className={cn(
            'inline-flex h-8 items-center rounded-full px-3 text-[13px] font-medium',
            props.value === option
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {option === 'annual'
            ? intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.annual',
                defaultMessage: 'Annual',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.monthly',
                defaultMessage: 'Monthly',
              })}
          {option === 'annual' && props.savingsLabel ? (
            <span className="ms-1.5 text-[11px] font-semibold text-primary">
              {props.savingsLabel}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}

function InvoiceList({ invoices }: { invoices: CustomerInvoice[] }) {
  const intl = useIntl()
  const format = useLocalDateFormatter()
  return (
    <ul
      data-settings-card=""
      className="divide-y divide-border/50 rounded-xl border border-border/50"
    >
      {invoices.map((invoice) => (
        <li key={invoice.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
          <span className="min-w-0 flex-1 truncate font-medium">
            {invoice.number ??
              intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.invoice',
                defaultMessage: 'Invoice',
              })}
          </span>
          <span className="hidden text-muted-foreground sm:inline">
            {formatDate(format, invoice.createdAt)}
          </span>
          <span className="tabular-nums">{formatUsd(invoice.amountCents, 2)}</span>
          <span className="hidden capitalize text-muted-foreground md:inline">
            {invoice.status}
          </span>
          {invoice.hostedUrl ? (
            <a
              href={invoice.hostedUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex text-muted-foreground hover:text-foreground"
              aria-label={intl.formatMessage({
                id: 'admin.settings.workspace.billingSettings.viewInvoice',
                defaultMessage: 'View invoice',
              })}
            >
              <ArrowTopRightOnSquareIcon className="size-3.5" />
            </a>
          ) : (
            <span className="size-3.5" />
          )}
        </li>
      ))}
    </ul>
  )
}

function PortalButton(props: { label: string; flow: 'card' | 'details' }) {
  return (
    <form method="post" action="/api/billing/session">
      <input type="hidden" name="action" value="portal" />
      <input type="hidden" name="flow" value={props.flow} />
      <Button size="sm" type="submit" variant="outline">
        {props.label}
        <ArrowTopRightOnSquareIcon className="size-3.5" />
      </Button>
    </form>
  )
}

/** e.g. "Oct 1, 2026"; a value that is not a date reads as given. */
function formatDate(format: LocalDateFormatter, iso: string): string {
  return format(iso, { year: 'numeric', month: 'short', day: 'numeric' }) || iso
}
