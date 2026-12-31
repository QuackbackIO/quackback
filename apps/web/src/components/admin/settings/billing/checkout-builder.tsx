import { FormattedMessage, useIntl } from 'react-intl'
import { lazy, Suspense, useId, useState } from 'react'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/solid'
import type { BillingProjectionOverview } from '@/lib/server/domains/billing/projection-overview'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import { Badge } from '@/components/ui/badge'
import { Button, NewTabHint } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { cn } from '@/lib/shared/utils'
import { annualSavingsText, priceUnit } from '@/components/admin/settings/billing/billing-words'
import { formatUsd } from '@/lib/shared/format-usd'
import {
  billingPlanAction,
  catalogueTrialDays,
  catalogueTrialedPlanIds,
  type BillingPlanAction,
  type PaidPlanId,
  resumePeriod,
} from '@/lib/shared/billing/plan-action'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  annualSavingsCents,
  checkoutSummary,
  isPaidPlanId,
  type BillingPeriod,
} from '@/lib/shared/billing/checkout-path'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { ScheduledDowngradeNotice } from './scheduled-downgrade'

/** The downgrade dialog loads when it opens, so the page never ships the plan limits list. */
const PlanDowngradeDialog = lazy(() =>
  import('./free-downgrade-dialog').then((module) => ({ default: module.PlanDowngradeDialog }))
)
const FreeDowngradeDialog = lazy(() =>
  import('./free-downgrade-dialog').then((module) => ({ default: module.FreeDowngradeDialog }))
)

type CataloguePlan = BillingCatalogue['plans'][number]

export type CheckoutSelection = {
  plan: PaidPlanId | null
  period: BillingPeriod
  /** Branding removal added to the order. */
  branding: boolean
}

/** A change never clears the plan, so deep links stay meaningful across edits. */
export type CheckoutSelectionChange = Partial<{
  plan: PaidPlanId
  period: BillingPeriod
  branding: boolean
}>

const PLANS_PATH = '/admin/settings/billing'
const COMPARE_FEATURES_HREF = 'https://quackback.io/pricing'

/**
 * The plan configurator: billing cycle, plan, and add-ons on the left,
 * a live order summary on the right, then one hand-off to hosted checkout.
 * Selection lives in the URL so an upgrade prompt can deep-link with the plan
 * preselected and a refresh keeps the choice.
 */
export function CheckoutBuilder(props: {
  overview: BillingProjectionOverview
  catalogue: BillingCatalogue
  selection: CheckoutSelection
  onChange: (next: CheckoutSelectionChange) => void
  /** Whether the viewer can change the plan; a plan set to end offers Resume only then. */
  canChangePlan?: boolean
}) {
  const intl = useIntl()
  const { overview, catalogue, selection } = props
  const paidPlans = catalogue.plans
    .filter((plan) => isPaidPlanId(plan.id))
    .sort((a, b) => a.rank - b.rank)
  const freePlan = catalogue.plans.find((plan) => plan.id === 'free') ?? null
  const selectedPlan = paidPlans.find((plan) => plan.id === selection.plan) ?? null
  const trialedPlanIds = catalogueTrialedPlanIds(catalogue)
  const trialDays = catalogueTrialDays(catalogue)
  const currentPeriod = resumePeriod(catalogue, props.canChangePlan === true)
  const savingsReference =
    selectedPlan ?? paidPlans.find((plan) => plan.recommended) ?? paidPlans[0]
  const savings = savingsReference
    ? annualSavingsText(intl, annualSavingsCents(savingsReference))
    : null
  const freeAction = freePlan ? billingPlanAction('free', overview, trialedPlanIds) : null
  const canPurchase = overview.canUpgrade || overview.canManageBilling
  const pending = catalogue.scheduledDowngrade
  const selectedAction = selectedPlan
    ? billingPlanAction(selectedPlan.id, overview, trialedPlanIds, currentPeriod, Boolean(pending))
    : null
  // Resuming is its own action: branding removal waits until the plan is kept.
  const resuming = selectedAction?.kind === 'resume'
  const branding = catalogue.brandingRemoval ?? null
  const canAddBranding =
    canPurchase && !resuming && (!pending || selectedAction?.kind === 'downgrade')
  const brandingInOrder = Boolean(
    branding && selection.branding && !overview.hideBranding && canAddBranding
  )

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <div className="space-y-8">
        {pending ? (
          <ScheduledDowngradeNotice
            key={pending.revision}
            catalogue={catalogue}
            currentName={overview.planName}
            canManage={overview.canManageBilling && props.canChangePlan === true}
          />
        ) : null}
        <section className="space-y-3">
          <SectionTitle>
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.billingCycle"
              defaultMessage="Billing cycle"
            />
          </SectionTitle>
          <CycleToggle
            value={selection.period}
            savingsLabel={savings}
            onChange={(period) => props.onChange({ period })}
          />
        </section>

        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <SectionTitle>
              <FormattedMessage
                id="admin.settings.workspace.checkoutBuilder.plan"
                defaultMessage="Plan"
              />
            </SectionTitle>
            <a
              href={PLANS_PATH}
              className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground hover:underline"
            >
              <FormattedMessage
                id="admin.settings.workspace.checkoutBuilder.compareAllPlans"
                defaultMessage="Compare all plans"
              />
              <ArrowTopRightOnSquareIcon className="size-3.5" />
            </a>
          </div>
          <div
            role="radiogroup"
            aria-label={intl.formatMessage({
              id: 'admin.settings.workspace.checkoutBuilder.plan2',
              defaultMessage: 'Plan',
            })}
            data-settings-card=""
            className="divide-y divide-border/50 overflow-hidden border-y border-t-transparent"
          >
            {freePlan && freeAction ? <FreePlanRow plan={freePlan} action={freeAction} /> : null}
            {paidPlans.map((plan) => (
              <PlanRow
                key={plan.id}
                plan={plan}
                period={selection.period}
                selected={plan.id === selection.plan}
                action={billingPlanAction(
                  plan.id,
                  overview,
                  trialedPlanIds,
                  currentPeriod,
                  Boolean(pending)
                )}
                trialActive={overview.trialActive && overview.plan === plan.id}
                onSelect={() => props.onChange({ plan: plan.id as PaidPlanId })}
              />
            ))}
          </div>
        </section>

        {branding ? (
          <section className="space-y-3">
            <SectionTitle>
              <FormattedMessage
                id="admin.settings.workspace.checkoutBuilder.addOns"
                defaultMessage="Add-ons"
              />
            </SectionTitle>
            <BrandingAddOnRow
              price={branding}
              period={selection.period}
              hideBranding={overview.hideBranding}
              canPurchase={canAddBranding}
              checked={brandingInOrder}
              onCheckedChange={(next) => props.onChange({ branding: next })}
            />
          </section>
        ) : null}
      </div>

      <OrderSummary
        overview={overview}
        plan={selectedPlan}
        period={selection.period}
        branding={brandingInOrder && branding ? branding : null}
        trialDays={trialDays}
        currentPlanRank={catalogue.plans.find((plan) => plan.id === overview.plan)?.rank ?? 0}
        action={selectedAction}
        changeBlocked={Boolean(pending && selectedAction?.kind === 'unavailable')}
      />
    </div>
  )
}

function SectionTitle(props: { children: React.ReactNode }) {
  return <h2 className="text-sm font-semibold">{props.children}</h2>
}

function CycleToggle(props: {
  value: BillingPeriod
  savingsLabel: string | null
  onChange: (next: BillingPeriod) => void
}) {
  const intl = useIntl()
  return (
    <div
      role="radiogroup"
      aria-label={intl.formatMessage({
        id: 'admin.settings.workspace.checkoutBuilder.billingCycle2',
        defaultMessage: 'Billing cycle',
      })}
      className="inline-flex items-center rounded-lg border border-border/50 bg-muted/30 p-1"
    >
      {(['monthly', 'annual'] as const).map((option) => {
        const active = props.value === option
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => props.onChange(option)}
            className={cn(
              'inline-flex h-8 items-center gap-2 rounded-md px-3 text-[13px] font-medium transition-colors',
              active
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {option === 'annual'
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.checkoutBuilder.yearly',
                  defaultMessage: 'Yearly',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.checkoutBuilder.monthly',
                  defaultMessage: 'Monthly',
                })}
            {option === 'annual' && props.savingsLabel ? (
              <Badge size="sm" variant={active ? 'default' : 'secondary'}>
                {props.savingsLabel}
              </Badge>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

function PlanRow(props: {
  plan: CataloguePlan
  period: BillingPeriod
  selected: boolean
  action: BillingPlanAction
  trialActive: boolean
  onSelect: () => void
}) {
  const intl = useIntl()
  const { plan } = props
  // A plan being resumed keeps its own cycle, whatever the toggle shows.
  const period = props.action.kind === 'resume' ? props.action.period : props.period
  const monthlyCents =
    period === 'annual' ? Math.round(plan.priceYearlyCents / 12) : plan.priceMonthlyCents
  const unit = `/${priceUnit(intl, 'mo')}`
  const current = props.action.kind === 'current' || props.action.kind === 'resume'
  return (
    <div
      role="radio"
      aria-checked={props.selected}
      tabIndex={0}
      onClick={props.onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          props.onSelect()
        }
      }}
      className={cn(
        'cursor-pointer px-5 py-4 outline-none transition-colors focus-visible:bg-muted/40',
        props.selected ? 'bg-primary/5 ring-1 ring-inset ring-primary/40' : 'hover:bg-muted/30'
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-sm font-semibold">{plan.name}</h3>
            {current ? (
              <Badge size="sm">
                {props.trialActive
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.checkoutBuilder.currentTrial',
                      defaultMessage: 'Current · trial',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.checkoutBuilder.current',
                      defaultMessage: 'Current',
                    })}
              </Badge>
            ) : plan.recommended ? (
              <Badge size="sm" variant="secondary">
                <FormattedMessage
                  id="admin.settings.workspace.checkoutBuilder.recommended"
                  defaultMessage="Recommended"
                />
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-[13px] text-muted-foreground">{plan.bestFor}</p>
          <a
            href={COMPARE_FEATURES_HREF}
            target="_blank"
            rel="noreferrer"
            className={`${INLINE_LINK} mt-1 inline-flex items-center gap-1 text-[13px]`}
            onClick={(event) => event.stopPropagation()}
          >
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.viewCompareFeatures"
              defaultMessage="View & compare features"
            />
            <NewTabHint />
            <ArrowTopRightOnSquareIcon className="size-3.5" />
          </a>
        </div>
        <p className="shrink-0 text-end">
          <span className="text-lg font-semibold tracking-tight tabular-nums">
            {formatUsd(monthlyCents, 0)}
          </span>
          <span className="block text-[12px] text-muted-foreground">
            {unit}
            {period === 'annual'
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.checkoutBuilder.billedYearlySuffix',
                  defaultMessage: ', billed yearly',
                })
              : ''}
          </span>
        </p>
      </div>
    </div>
  )
}

function FreePlanRow(props: { plan: CataloguePlan; action: BillingPlanAction }) {
  const [open, setOpen] = useState(false)
  const current = props.action.kind === 'current'
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="text-sm font-semibold">{props.plan.name}</h3>
          {current ? (
            <Badge size="sm">
              <FormattedMessage
                id="admin.settings.workspace.checkoutBuilder.current"
                defaultMessage="Current"
              />
            </Badge>
          ) : null}
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">{props.plan.bestFor}</p>
        <a
          href={COMPARE_FEATURES_HREF}
          target="_blank"
          rel="noreferrer"
          className={`${INLINE_LINK} mt-1 inline-flex items-center gap-1 text-[13px]`}
        >
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.viewCompareFeatures2"
            defaultMessage="View & compare features"
          />
          <NewTabHint />
          <ArrowTopRightOnSquareIcon className="size-3.5" />
        </a>
        {props.action.kind === 'downgrade' ? (
          <div className="mt-3">
            <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
              <FormattedMessage
                id="admin.settings.workspace.checkoutBuilder.downgradeToFree"
                defaultMessage="Downgrade to Free"
              />
            </Button>
            {open ? (
              <Suspense fallback={null}>
                <FreeDowngradeDialog open onOpenChange={setOpen} />
              </Suspense>
            ) : null}
          </div>
        ) : null}
      </div>
      <p className="shrink-0 text-end">
        <span className="text-lg font-semibold tracking-tight tabular-nums">$0</span>
        <span className="block text-[12px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.forever"
            defaultMessage="forever"
          />
        </span>
      </p>
    </div>
  )
}

type BrandingPrice = NonNullable<BillingCatalogue['brandingRemoval']>

function brandingCents(price: BrandingPrice, period: BillingPeriod): number {
  return period === 'annual' ? price.annualCents : price.monthlyCents
}

function BrandingAddOnRow(props: {
  price: BrandingPrice
  period: BillingPeriod
  hideBranding: boolean
  canPurchase: boolean
  checked: boolean
  onCheckedChange: (next: boolean) => void
}) {
  const intl = useIntl()
  const intervalLabel = priceUnit(intl, props.period === 'annual' ? 'yr' : 'mo')
  const price = `${formatUsd(brandingCents(props.price, props.period), 0)}/${intervalLabel}`
  const selectable = !props.hideBranding && props.canPurchase
  // The box is a native <button> (see ui/checkbox): it gets no native label
  // re-dispatch, so the row owns the toggle via htmlFor — one path only, no
  // double-fire, real browsers and fireEvent alike.
  const boxId = useId()
  return (
    <div
      data-settings-card=""
      className={cn(
        'flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3',
        selectable && 'cursor-pointer',
        props.checked && 'bg-primary/5 ring-1 ring-inset ring-primary/40'
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {selectable ? (
          <Checkbox
            id={boxId}
            className="mt-0.5"
            checked={props.checked}
            onCheckedChange={(value) => props.onCheckedChange(value === true)}
            aria-label={intl.formatMessage({
              id: 'admin.settings.workspace.checkoutBuilder.addBrandingRemovalTo',
              defaultMessage: 'Add branding removal to the order',
            })}
          />
        ) : null}
        <div className="min-w-0">
          <label htmlFor={boxId} className="block cursor-pointer text-[13px] font-medium">
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.removeQuackbackBranding"
              defaultMessage="Remove Quackback branding"
            />
          </label>
          <div className="text-[12px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.hideBranding"
              defaultMessage={
                'Hide "Powered by Quackback" and the Quackback logo on the portal, widget, and emails. Billed with your plan on the same {period, select, annual {yearly} other {monthly}} cycle.'
              }
              values={{ period: props.period }}
            />
          </div>
        </div>
      </div>
      {props.hideBranding ? (
        <Badge size="sm" variant="secondary">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.included"
            defaultMessage="Included"
          />
        </Badge>
      ) : (
        <span className="shrink-0 text-[13px] font-medium tabular-nums">{price}</span>
      )}
    </div>
  )
}

function OrderSummary(props: {
  changeBlocked: boolean
  overview: BillingProjectionOverview
  plan: CataloguePlan | null
  period: BillingPeriod
  branding: BrandingPrice | null
  trialDays: number
  currentPlanRank: number
  action: BillingPlanAction | null
}) {
  const intl = useIntl()
  const format = useLocalDateFormatter()
  const { overview, plan, period } = props
  const canAct = overview.canUpgrade || overview.canManageBilling
  const resume = props.action?.kind === 'resume' ? props.action : null
  const summary = plan ? checkoutSummary(plan, period) : null
  const intervalLabel = priceUnit(intl, period === 'annual' ? 'year' : 'mo')
  const fromPaid = overview.plan !== 'free' && !overview.trialActive
  const movingDown = plan != null && fromPaid && plan.rank < props.currentPlanRank
  // A plan the workspace is already on (or none at all) is not charged, which
  // leaves branding removal as the only purchasable line.
  const planCharged = summary != null && props.action?.kind !== 'current' && !resume
  const brandingOnly = props.branding != null && !planCharged
  const addOnCents = props.branding ? brandingCents(props.branding, period) : 0
  const totalCents = (planCharged ? summary.totalCents : 0) + addOnCents
  const hasOrder = summary != null || props.branding != null

  return (
    <aside className="lg:sticky lg:top-6">
      <div data-settings-card="" className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b border-border/50 px-5 py-4">
          <h2 className="text-sm font-semibold">
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.orderSummary"
              defaultMessage="Order summary"
            />
          </h2>
        </div>
        {resume && plan ? (
          <ResumeSummary plan={plan} period={resume.period} />
        ) : hasOrder ? (
          <div className="space-y-4 px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">
                {plan
                  ? intl.formatMessage(
                      {
                        id: 'admin.settings.workspace.checkoutBuilder.planName',
                        defaultMessage: '{plan} plan',
                      },
                      { plan: plan.name }
                    )
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.checkoutBuilder.addOnsOnly',
                      defaultMessage: 'Add-ons only',
                    })}
              </span>
              <Badge size="sm" variant="secondary">
                {period === 'annual'
                  ? intl.formatMessage({
                      id: 'admin.settings.workspace.checkoutBuilder.yearly',
                      defaultMessage: 'Yearly',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.workspace.checkoutBuilder.monthly',
                      defaultMessage: 'Monthly',
                    })}
              </Badge>
            </div>
            <div className="space-y-2 text-[13px]">
              {plan && summary && planCharged ? (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">
                    {intl.formatMessage(
                      {
                        id: 'admin.settings.workspace.checkoutBuilder.workspaceTimes',
                        defaultMessage: 'Workspace × {price}/{unit}',
                      },
                      {
                        price: formatUsd(summary.unitCents, 0),
                        unit: intervalLabel,
                      }
                    )}
                  </span>
                  <span className="tabular-nums">
                    {formatUsd(summary.totalCents, 0)}/{intervalLabel}
                  </span>
                </div>
              ) : null}
              {props.branding ? (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.workspace.checkoutBuilder.removeBranding"
                      defaultMessage="Remove Quackback branding"
                    />
                  </span>
                  <span className="tabular-nums">
                    {formatUsd(addOnCents, 0)}/{intervalLabel}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="flex items-baseline justify-between gap-3 border-t border-border/50 pt-3">
              <span className="text-sm font-medium">
                <FormattedMessage
                  id="admin.settings.workspace.checkoutBuilder.total"
                  defaultMessage="Total"
                />
              </span>
              <span className="text-lg font-semibold tracking-tight tabular-nums">
                {formatUsd(totalCents, 0)}/{intervalLabel}
              </span>
            </div>
            {period === 'annual' ? (
              <div className="flex items-baseline justify-between gap-3 text-[12px] text-muted-foreground">
                <span>
                  <FormattedMessage
                    id="admin.settings.workspace.checkoutBuilder.monthlyEquivalent"
                    defaultMessage="Monthly equivalent"
                  />
                </span>
                <span className="tabular-nums">
                  {formatUsd(Math.round(totalCents / 12), 0)}/{priceUnit(intl, 'mo')}
                </span>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="px-5 py-4 text-[13px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.checkoutBuilder.pickAPlanTo"
              defaultMessage="Pick a plan to see your total."
            />
          </p>
        )}
        <div className="space-y-3 border-t border-border/50 px-5 py-4">
          <SummaryAction
            plan={plan}
            period={period}
            brandingCents={props.branding != null ? addOnCents : null}
            brandingOnly={brandingOnly}
            action={props.action}
            canAct={canAct}
            trialDays={props.trialDays}
          />
          <p className="text-[12px] leading-snug text-muted-foreground">
            {props.changeBlocked
              ? null
              : !canAct
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.checkoutBuilder.ownersOnly',
                    defaultMessage: 'Only workspace owners can change the plan.',
                  })
                : brandingOnly
                  ? plan
                    ? intl.formatMessage({
                        id: 'admin.settings.workspace.checkoutBuilder.addOnOnly',
                        defaultMessage:
                          'You are already on this plan; only the add-on is charged, pro-rata on your current subscription.',
                      })
                    : intl.formatMessage({
                        id: 'admin.settings.workspace.checkoutBuilder.brandingRenews',
                        defaultMessage:
                          'Payment is handled by Stripe. Branding removal renews on its own cycle until you cancel it.',
                      })
                  : resume
                    ? intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.checkoutBuilder.planEnds',
                          defaultMessage: 'Your plan ends {date}.',
                        },
                        {
                          date:
                            format(resume.endsAt, {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            }) || resume.endsAt,
                        }
                      )
                    : props.action?.kind === 'current'
                      ? intl.formatMessage({
                          id: 'admin.settings.workspace.checkoutBuilder.alreadyOnPlan',
                          defaultMessage: 'You are already on this plan.',
                        })
                      : overview.trialActive
                        ? intl.formatMessage({
                            id: 'admin.settings.workspace.checkoutBuilder.endsTrial',
                            defaultMessage:
                              'Payment is handled by Stripe. Billing starts today and your trial ends when it goes through.',
                          })
                        : movingDown
                          ? intl.formatMessage({
                              id: 'admin.settings.workspace.checkoutBuilder.lowerPlan',
                              defaultMessage:
                                'Payment is handled by Stripe. Moving to a lower plan takes effect at the end of the current period.',
                            })
                          : fromPaid
                            ? intl.formatMessage({
                                id: 'admin.settings.workspace.checkoutBuilder.movingUp',
                                defaultMessage:
                                  'Payment is handled by Stripe. Moving up applies now, billed pro-rata.',
                              })
                            : intl.formatMessage({
                                id: 'admin.settings.workspace.checkoutBuilder.stripe',
                                defaultMessage: 'Payment is handled by Stripe.',
                              })}
          </p>
        </div>
      </div>
    </aside>
  )
}

/** A resume charges nothing now; the plan renews at its own price and period. */
function ResumeSummary(props: { plan: CataloguePlan; period: BillingPeriod }) {
  const intl = useIntl()
  const summary = checkoutSummary(props.plan, props.period)
  const unit = priceUnit(intl, props.period === 'annual' ? 'year' : 'mo')
  return (
    <div className="space-y-4 px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">
          {intl.formatMessage(
            {
              id: 'admin.settings.workspace.checkoutBuilder.planName',
              defaultMessage: '{plan} plan',
            },
            { plan: props.plan.name }
          )}
        </span>
        <Badge size="sm" variant="secondary">
          {props.period === 'annual'
            ? intl.formatMessage({
                id: 'admin.settings.workspace.checkoutBuilder.yearly',
                defaultMessage: 'Yearly',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.checkoutBuilder.monthly',
                defaultMessage: 'Monthly',
              })}
        </Badge>
      </div>
      <div className="space-y-1">
        <p className="text-[13px] text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'admin.settings.workspace.checkoutBuilder.resumeRenewsAt',
              defaultMessage: 'Renews at {price}/{unit}',
            },
            { price: formatUsd(summary.totalCents, 0), unit }
          )}
        </p>
        <p className="text-[12px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.resumeKeepsCycle"
            defaultMessage="Resuming keeps the {period, select, annual {yearly} other {monthly}} cycle."
            values={{ period: props.period }}
          />
        </p>
      </div>
      <div className="flex items-baseline justify-between gap-3 border-t border-border/50 pt-3">
        <span className="text-sm font-medium">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.dueToday"
            defaultMessage="Due today"
          />
        </span>
        <span className="text-lg font-semibold tracking-tight tabular-nums">{formatUsd(0, 0)}</span>
      </div>
    </div>
  )
}

function SummaryAction(props: {
  plan: CataloguePlan | null
  period: BillingPeriod
  brandingCents: number | null
  brandingOnly: boolean
  action: BillingPlanAction | null
  canAct: boolean
  trialDays: number
}) {
  const { plan, action } = props
  if (props.brandingOnly && props.canAct) {
    return (
      <form method="post" action="/api/billing/session">
        <input type="hidden" name="action" value="branding" />
        <input type="hidden" name="billingPeriod" value={props.period} />
        <Button type="submit" className="w-full">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.continueToPayment"
            defaultMessage="Continue to payment"
          />
        </Button>
      </form>
    )
  }
  if (!plan || !action || !isPaidPlanId(plan.id)) {
    return (
      <Button type="button" className="w-full" disabled>
        <FormattedMessage
          id="admin.settings.workspace.checkoutBuilder.continueToPayment2"
          defaultMessage="Continue to payment"
        />
      </Button>
    )
  }
  if (action.kind === 'resume') {
    return (
      <form method="post" action="/api/billing/session">
        <input type="hidden" name="action" value="checkout" />
        <input type="hidden" name="planId" value={action.planId} />
        <input type="hidden" name="billingPeriod" value={action.period} />
        <input type="hidden" name="intent" value="resume" />
        <input type="hidden" name="endsAt" value={action.endsAt} />
        <Button type="submit" className="w-full">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.resumePlan"
            defaultMessage="Resume plan"
          />
        </Button>
      </form>
    )
  }
  if (action.kind === 'current') {
    return (
      <Button type="button" className="w-full" variant="outline" disabled>
        <FormattedMessage
          id="admin.settings.workspace.checkoutBuilder.currentPlan"
          defaultMessage="Current plan"
        />
      </Button>
    )
  }
  if (action.kind === 'downgrade') {
    return (
      <PaidDowngradeAction
        planName={plan.name}
        planId={action.planId}
        period={props.period}
        planCents={checkoutSummary(plan, props.period).totalCents}
        brandingCents={props.brandingCents}
      />
    )
  }
  if (!props.canAct || action.kind === 'unavailable') {
    return (
      <Button type="button" className="w-full" disabled>
        <FormattedMessage
          id="admin.settings.workspace.checkoutBuilder.continueToPayment3"
          defaultMessage="Continue to payment"
        />
      </Button>
    )
  }
  return (
    <div className="space-y-2">
      <form method="post" action="/api/billing/session">
        <input type="hidden" name="action" value="checkout" />
        <input type="hidden" name="planId" value={plan.id} />
        <input type="hidden" name="billingPeriod" value={props.period} />
        {props.brandingCents !== null ? (
          <input type="hidden" name="brandingRemoval" value="true" />
        ) : null}
        <Button type="submit" className="w-full">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.continueToPayment4"
            defaultMessage="Continue to payment"
          />
        </Button>
      </form>
      {action.kind === 'trial' ? (
        <TrialInstead planId={action.planId} planName={plan.name} trialDays={props.trialDays} />
      ) : null}
    </div>
  )
}

function PaidDowngradeAction(props: {
  planName: string
  planId: string
  period: BillingPeriod
  planCents: number
  brandingCents: number | null
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button type="button" className="w-full" variant="outline" onClick={() => setOpen(true)}>
        <FormattedMessage
          id="admin.settings.workspace.checkoutBuilder.downgradeTo"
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
            checkout={{
              period: props.period,
              planCents: props.planCents,
              brandingCents: props.brandingCents,
            }}
          />
        </Suspense>
      ) : null}
    </>
  )
}

function TrialInstead(props: { planId: PaidPlanId; planName: string; trialDays: number }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const formId = `checkout-trial-${props.planId}`
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full"
        onClick={() => setOpen(true)}
      >
        <FormattedMessage
          id="admin.settings.workspace.checkoutBuilder.orTry"
          defaultMessage={'Or try {plan} free for {days} days'}
          values={{ plan: props.planName, days: props.trialDays }}
        />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={intl.formatMessage(
          {
            id: 'admin.settings.workspace.checkoutBuilder.tryTitle',
            defaultMessage: 'Try {plan} for {days} days?',
          },
          { plan: props.planName, days: props.trialDays }
        )}
        description={intl.formatMessage(
          {
            id: 'admin.settings.workspace.checkoutBuilder.tryDescription',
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
            id: 'admin.settings.workspace.checkoutBuilder.startPlanTrial',
            defaultMessage: 'Start {plan} trial',
          },
          { plan: props.planName }
        )}
        onConfirm={() => {
          const form = document.getElementById(formId) as HTMLFormElement | null
          form?.requestSubmit()
        }}
      />
      <form id={formId} method="post" action="/api/billing/trial" className="hidden">
        <input type="hidden" name="planId" value={props.planId} />
      </form>
    </>
  )
}
