import { FormattedMessage, useIntl } from 'react-intl'
import { lazy, Suspense, useState } from 'react'
import type { BillingProjectionOverview } from '@/lib/server/domains/billing/projection-overview'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/shared/utils'
import { formatUsd } from '@/lib/shared/format-usd'
import { annualSavingsCents } from '@/lib/shared/billing/checkout-path'
import { annualSavingsText, priceUnit } from '@/components/admin/settings/billing/billing-words'
import {
  billingPlanAction,
  catalogueTrialedPlanIds,
  type PaidPlanId,
} from '@/lib/shared/billing/plan-action'
import { SubscribeDialog } from './subscribe-dialog'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'

// Both load only when they show: the dialog on a click, the list for a
// workspace over its plan. The page itself ships no plan limits code.
const FreeDowngradeDialog = lazy(() =>
  import('./free-downgrade-dialog').then((module) => ({ default: module.FreeDowngradeDialog }))
)
const PlanLimitsOverList = lazy(() => import('./plan-limits-over-list'))

/** What happened and what is being asked. */
function TrialChoiceLead(props: { trialPlanName: string | null }) {
  const intl = useIntl()
  const name = props.trialPlanName
  return (
    <div className="space-y-1.5">
      <h2 className="text-base font-semibold">
        {name
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.trialExpired.planTrialEnded',
                defaultMessage: 'Your {plan} trial has ended',
              },
              { plan: name }
            )
          : intl.formatMessage({
              id: 'admin.settings.workspace.trialExpired.trialEnded',
              defaultMessage: 'Your trial has ended',
            })}
      </h2>
      <p className="text-sm text-muted-foreground">
        {name
          ? intl.formatMessage(
              {
                id: 'admin.settings.workspace.trialExpired.continuesPlan',
                defaultMessage:
                  "Choose how this workspace continues: upgrade to {plan}, or downgrade to Free once anything over Free's limits is fixed. Everything you built is still here.",
              },
              { plan: name }
            )
          : intl.formatMessage({
              id: 'admin.settings.workspace.trialExpired.continues',
              defaultMessage:
                "Choose how this workspace continues: upgrade to a paid plan, or downgrade to Free once anything over Free's limits is fixed. Everything you built is still here.",
            })}
      </p>
    </div>
  )
}

export function TrialExpiredBilling(props: {
  overview: BillingProjectionOverview
  catalogue: BillingCatalogue | null
  catalogueError: string | null
  limits?: PlanLimitsPage | null
}) {
  const intl = useIntl()
  const [period, setPeriod] = useState<'monthly' | 'annual'>('annual')
  const [selectedId, setSelectedId] = useState<PaidPlanId | 'free'>(
    (props.overview.trialPlanId as PaidPlanId | undefined) ?? 'pro'
  )
  const [subscribeOpen, setSubscribeOpen] = useState(false)
  const [freeOpen, setFreeOpen] = useState(false)

  const { overview, catalogue } = props
  const trialedPlanIds = catalogueTrialedPlanIds(catalogue)
  const plans = catalogue?.plans ?? []
  const selected = plans.find((plan) => plan.id === selectedId)
  const paidSelected = selected && selected.id !== 'free' ? selected : null

  return (
    <div className="space-y-6">
      <TrialChoiceLead trialPlanName={overview.trialPlanName ?? null} />

      {props.limits?.enabled &&
      (props.limits.phase === 'grace' || props.limits.phase === 'enforced') &&
      props.limits.issues.length > 0 ? (
        <Suspense fallback={null}>
          <PlanLimitsOverList limits={props.limits} />
        </Suspense>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.trialExpiredBilling.1ConfigurePlan"
                  defaultMessage="1 Configure plan"
                />
              </p>
              <h2 className="mt-1 text-base font-semibold">
                <FormattedMessage
                  id="admin.settings.workspace.trialExpiredBilling.billingCycle"
                  defaultMessage="Billing cycle"
                />
              </h2>
            </div>
            <PeriodToggle
              value={period}
              savingsLabel={
                paidSelected ? annualSavingsText(intl, annualSavingsCents(paidSelected)) : null
              }
              onChange={setPeriod}
            />
          </div>

          {props.catalogueError ? (
            <p role="alert" className="text-[13px] text-destructive">
              <FormattedMessage
                id="admin.settings.workspace.trialExpired.couldNotLoadPlans"
                defaultMessage={'Couldn’t load plans. {error}'}
                values={{ error: props.catalogueError }}
              />
            </p>
          ) : null}

          <div data-settings-card="" className="overflow-hidden rounded-xl border bg-card">
            {plans.map((plan) => {
              const action = billingPlanAction(plan.id, overview, trialedPlanIds)
              const isCurrent = overview.trialPlanId
                ? plan.id === overview.trialPlanId
                : plan.id === 'free'
              const isSelected = plan.id === selectedId
              const monthly =
                period === 'annual'
                  ? Math.round(plan.priceYearlyCents / 12)
                  : plan.priceMonthlyCents
              return (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => setSelectedId(plan.id as PaidPlanId | 'free')}
                  className={cn(
                    'flex w-full items-start justify-between gap-3 border-b border-border/50 px-5 py-4 text-start last:border-b-0',
                    isSelected && 'bg-primary/5'
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold">{plan.name}</span>
                      {isCurrent ? (
                        <Badge size="sm" variant="secondary">
                          <FormattedMessage
                            id="admin.settings.workspace.trialExpiredBilling.current"
                            defaultMessage="Current"
                          />
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-[13px] text-muted-foreground">{plan.bestFor}</p>
                    {plan.id === 'free' ? (
                      <span
                        className={`${INLINE_LINK} mt-2 inline-flex text-[13px]`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setFreeOpen(true)
                        }}
                      >
                        <FormattedMessage
                          id="admin.settings.workspace.trialExpiredBilling.downgradeToFreePlan"
                          defaultMessage="Downgrade to Free plan"
                        />
                      </span>
                    ) : null}
                  </div>
                  <p className="shrink-0 text-end">
                    <span className="text-lg font-semibold tabular-nums">
                      {formatUsd(monthly, 0)}
                    </span>
                    <span className="block text-[12px] text-muted-foreground">
                      {plan.id === 'free'
                        ? intl.formatMessage({
                            id: 'admin.settings.workspace.trialExpired.forever',
                            defaultMessage: 'forever',
                          })
                        : `/${priceUnit(intl, 'mo')}`}
                    </span>
                  </p>
                  {action.kind === 'subscribe' || action.kind === 'current' ? (
                    <span className="sr-only">{plan.name}</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>

        <aside className="space-y-3 lg:pt-8">
          <p className="text-[11px] font-medium text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.trialExpiredBilling.2Payment"
              defaultMessage="2 Payment"
            />
          </p>
          <div data-settings-card="" className="rounded-xl border bg-card p-5">
            <h3 className="text-sm font-semibold">
              <FormattedMessage
                id="admin.settings.workspace.trialExpiredBilling.orderSummary"
                defaultMessage="Order summary"
              />
            </h3>
            {paidSelected ? (
              <OrderSummary plan={paidSelected} period={period} />
            ) : (
              <p className="mt-3 text-[13px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.trialExpiredBilling.freeHasNoCharge"
                  defaultMessage="Free has no charge. Fix anything over the Free plan, then downgrade."
                />
              </p>
            )}
            {paidSelected ? (
              <Button className="mt-4 w-full" type="button" onClick={() => setSubscribeOpen(true)}>
                <FormattedMessage
                  id="admin.settings.workspace.trialExpiredBilling.continueToPayment"
                  defaultMessage="Continue to payment"
                />
              </Button>
            ) : (
              <Button className="mt-4 w-full" type="button" onClick={() => setFreeOpen(true)}>
                <FormattedMessage
                  id="admin.settings.workspace.trialExpiredBilling.downgradeToFree"
                  defaultMessage="Downgrade to Free"
                />
              </Button>
            )}
          </div>
        </aside>
      </div>

      {paidSelected && subscribeOpen ? (
        <SubscribeDialog
          open
          plan={paidSelected}
          endsTrial
          period={period}
          onOpenChange={setSubscribeOpen}
        />
      ) : null}
      {freeOpen ? (
        <Suspense fallback={null}>
          <FreeDowngradeDialog
            open
            onOpenChange={setFreeOpen}
            cancelLabel={intl.formatMessage({
              id: 'admin.settings.workspace.trialExpiredBilling.backToPlans',
              defaultMessage: 'Back to plans',
            })}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

function OrderSummary(props: {
  plan: BillingCatalogue['plans'][number]
  period: 'monthly' | 'annual'
}) {
  const intl = useIntl()
  const yearly = props.period === 'annual'
  const unit = yearly ? props.plan.priceYearlyCents : props.plan.priceMonthlyCents
  const monthly = yearly ? Math.round(unit / 12) : unit
  return (
    <dl className="mt-4 space-y-2 text-[13px]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <dt className="font-medium">
            <FormattedMessage
              id="admin.settings.workspace.trialExpired.planName"
              defaultMessage={'{plan} plan'}
              values={{ plan: props.plan.name }}
            />
          </dt>
          <dd className="text-muted-foreground">
            {yearly
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.trialExpired.billedYearly',
                  defaultMessage: 'Billed yearly',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.trialExpired.billedMonthly',
                  defaultMessage: 'Billed monthly',
                })}
          </dd>
        </div>
        <dd className="font-medium tabular-nums">
          {formatUsd(unit, 0)}
          {`/${priceUnit(intl, yearly ? 'year' : 'mo')}`}
        </dd>
      </div>
      <div className="flex items-center justify-between border-t border-border/50 pt-2">
        <dt className="font-medium">
          <FormattedMessage
            id="admin.settings.workspace.trialExpiredBilling.total"
            defaultMessage="Total"
          />
        </dt>
        <dd className="font-medium tabular-nums">
          {formatUsd(unit, 0)}
          {`/${priceUnit(intl, yearly ? 'year' : 'mo')}`}
        </dd>
      </div>
      {yearly ? (
        <div className="flex items-center justify-between text-muted-foreground">
          <dt>
            <FormattedMessage
              id="admin.settings.workspace.trialExpiredBilling.monthlyEquivalent"
              defaultMessage="Monthly equivalent"
            />
          </dt>
          <dd className="tabular-nums">
            {formatUsd(monthly, 0)}/{priceUnit(intl, 'mo')}
          </dd>
        </div>
      ) : null}
    </dl>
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
        id: 'admin.settings.workspace.trialExpiredBilling.billingPeriod',
        defaultMessage: 'Billing period',
      })}
      className="inline-flex items-center rounded-full border border-border/50 bg-muted/30 p-0.5"
    >
      {(['monthly', 'annual'] as const).map((option) => (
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
          {option === 'annual' ? (
            <>
              <FormattedMessage
                id="admin.settings.workspace.trialExpired.yearly"
                defaultMessage="Yearly"
              />
              {props.savingsLabel ? (
                <span className="ms-1.5 text-[11px] font-semibold text-primary">
                  {props.savingsLabel}
                </span>
              ) : null}
            </>
          ) : (
            intl.formatMessage({
              id: 'admin.settings.workspace.trialExpired.monthly',
              defaultMessage: 'Monthly',
            })
          )}
        </button>
      ))}
    </div>
  )
}
