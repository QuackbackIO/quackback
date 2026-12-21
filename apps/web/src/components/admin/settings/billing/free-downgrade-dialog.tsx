import { FormattedMessage, useIntl } from 'react-intl'
import { useEffect, useState } from 'react'
import { fetchDowngradePreviewFn } from '@/lib/client/queries/billing'
import type { DowngradeApproval } from '@/lib/shared/billing/paid-downgrade'
import { checkoutPath, isPaidPlanId } from '@/lib/shared/billing/checkout-path'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type {
  PlanCapInfo,
  PlanDowngradeIssue,
  PlanLostFeatureKey,
} from '@/lib/shared/billing/plan-downgrade'
import { errorText } from '@/lib/client/error-text'
import {
  billingErrorText,
  infoRowNoteText,
  lostFeatureText,
  removeActionText,
} from '@/components/admin/settings/billing/billing-words'
import { DowngradePrice, type DowngradePrices } from './downgrade-price'
import { PlanLimitIssues, type PlanLimitRow } from './plan-limit-issues'

export function PlanDowngradeDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  planId: string
  planName: string
  checkout?: DowngradePrices
  /** The way out: Cancel, or back to the plans after an ended trial. */
  cancelLabel?: string
}) {
  const intl = useIntl()
  const [issues, setIssues] = useState<PlanDowngradeIssue[]>([])
  const [info, setInfo] = useState<PlanCapInfo[]>([])
  const [features, setFeatures] = useState<PlanLostFeatureKey[]>([])
  const [resolvedName, setResolvedName] = useState(props.planName)
  const [loading, setLoading] = useState(true)
  const [approval, setApproval] = useState<DowngradeApproval | null>(null)
  const [error, setError] = useState<string | null>(null)
  const blocked = issues.length > 0

  useEffect(() => {
    if (!props.open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setApproval(null)
    void fetchDowngradePreviewFn({ data: { planId: props.planId } })
      .then((preview) => {
        if (cancelled) return
        if (preview.approval === 'unavailable') {
          setError(
            intl.formatMessage({
              id: 'admin.settings.workspace.freeDowngradeDialog.renewalUnavailable',
              defaultMessage:
                'Could not confirm the renewal date. Check your plan in Billing and try again.',
            })
          )
          return
        }
        if (
          preview.samePeriodOnly &&
          props.checkout &&
          preview.approval &&
          props.checkout.period !== preview.approval.billingPeriod
        ) {
          setError(billingErrorText(intl, 'billing_interval_conflict'))
          return
        }
        setApproval(preview.approval ?? null)
        setIssues(preview.issues)
        setInfo(preview.info)
        setFeatures(preview.featureKeysDisabled)
        setResolvedName(preview.planName)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(
          errorText(
            err,
            intl.formatMessage({
              id: 'admin.settings.workspace.freeDowngradeDialog.checkFailed',
              defaultMessage: 'Could not check this plan',
            })
          )
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [props.open, props.planId, props.checkout?.period, intl])

  const planName = resolvedName || props.planName
  const confirmLabel = intl.formatMessage(
    {
      id: 'admin.settings.workspace.freeDowngradeDialog.downgradeTo',
      defaultMessage: 'Downgrade to {plan}',
    },
    { plan: planName }
  )

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{confirmLabel}</DialogTitle>
          <DialogDescription>
            {blocked
              ? intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.freeDowngradeDialog.includesLess',
                    defaultMessage: '{plan} includes less than you use today.',
                  },
                  { plan: planName }
                )
              : intl.formatMessage(
                  {
                    id: 'admin.settings.workspace.freeDowngradeDialog.checkWhatChanges',
                    defaultMessage: 'Check what changes on {plan}, then confirm.',
                  },
                  { plan: planName }
                )}
          </DialogDescription>
        </DialogHeader>

        {approval && !loading && !error ? (
          <p className="text-sm">
            <FormattedMessage
              id="admin.settings.workspace.freeDowngradeDialog.renewalDate"
              defaultMessage="You keep your current plan until {date}. Your new price and limits start then. Scheduling this change creates no charge or credit."
              values={{ date: intl.formatDate(approval.effectiveAt, { dateStyle: 'long' }) }}
            />
            {approval.revision ? (
              <>
                {' '}
                <FormattedMessage
                  id="admin.settings.workspace.freeDowngradeDialog.replacesSchedule"
                  defaultMessage="This replaces your scheduled downgrade."
                />
              </>
            ) : null}
          </p>
        ) : null}

        {props.checkout && approval && !loading && !error ? (
          <DowngradePrice {...props.checkout} />
        ) : null}

        {loading ? (
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.freeDowngradeDialog.checking"
              defaultMessage={'Checking this workspace against {plan}…'}
              values={{ plan: planName }}
            />
          </p>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : blocked || info.length > 0 ? (
          <PlanLimitIssues
            rows={[
              ...issues.map((issue): PlanLimitRow => ({
                key: issue.key,
                used: issue.used,
                cap: issue.cap,
                status: 'over',
                actions: (
                  <Button size="sm" variant="outline" asChild>
                    <a href={issue.href}>
                      {removeActionText(intl, issue.key, issue.used - issue.cap)}
                    </a>
                  </Button>
                ),
              })),
              ...info.map((row): PlanLimitRow => ({
                key: row.key,
                used: row.used,
                cap: row.cap,
                status: 'info',
                note: infoRowNoteText(intl, row),
              })),
            ]}
          />
        ) : null}

        {!loading && !error && blocked ? (
          <p className="text-[13px] text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.freeDowngradeDialog.fixToDowngrade"
              defaultMessage={'Fix these issues to downgrade to {plan}.'}
              values={{ plan: planName }}
            />
          </p>
        ) : null}

        {!loading && !error && !blocked ? (
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.freeDowngradeDialog.fits"
              defaultMessage={'This workspace fits the {plan} plan.'}
              values={{ plan: planName }}
            />
          </p>
        ) : null}

        {features.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              <FormattedMessage
                id="admin.settings.workspace.freeDowngradeDialog.whatPauses"
                defaultMessage={'What pauses on {plan}'}
                values={{ plan: planName }}
              />
            </p>
            <ul className="space-y-1 rounded-xl border border-border px-4 py-3">
              {features.map((key) => (
                <li key={key} className="flex gap-2 text-[13px] text-muted-foreground">
                  <span className="mt-[7px] size-1 shrink-0 rounded-full bg-muted-foreground/70" />
                  {lostFeatureText(intl, key)}
                </li>
              ))}
            </ul>
            <p className="text-[13px] text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.freeDowngradeDialog.nothingIsDeletedIt"
                defaultMessage="Nothing is deleted. It comes back when you upgrade."
              />
            </p>
          </div>
        ) : null}

        <DialogFooter>
          {/* While anything is over, staying is the one action: no greyed-out switch. */}
          <Button
            type="button"
            variant={blocked && !loading && !error ? 'default' : 'outline'}
            onClick={() => props.onOpenChange(false)}
          >
            {props.cancelLabel ??
              intl.formatMessage({
                id: 'admin.settings.workspace.freeDowngradeDialog.cancel',
                defaultMessage: 'Cancel',
              })}
          </Button>
          {blocked && !loading && !error ? null : loading || error ? (
            <Button type="button" variant="outline" disabled>
              {loading
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.freeDowngradeDialog.checkingShort',
                    defaultMessage: 'Checking…',
                  })
                : confirmLabel}
            </Button>
          ) : props.planId === 'free' ? (
            <form method="post" action="/api/billing/session">
              <input type="hidden" name="action" value="downgrade" />
              <input type="hidden" name="planId" value="free" />
              {approval?.revision ? (
                <input type="hidden" name="revision" value={approval.revision} />
              ) : null}
              <Button type="submit" variant="destructive" className="w-full">
                {confirmLabel}
              </Button>
            </form>
          ) : props.checkout && isPaidPlanId(props.planId) ? (
            <form method="post" action="/api/billing/session">
              <input type="hidden" name="action" value="checkout" />
              <input type="hidden" name="planId" value={props.planId} />
              <input type="hidden" name="billingPeriod" value={props.checkout.period} />
              {approval ? (
                <>
                  <input type="hidden" name="intent" value="downgrade" />
                  <input type="hidden" name="fromPlan" value={approval.planId} />
                  <input type="hidden" name="fromPeriod" value={approval.billingPeriod} />
                  <input type="hidden" name="endsAt" value={approval.effectiveAt} />
                  {approval.revision ? (
                    <input type="hidden" name="revision" value={approval.revision} />
                  ) : null}
                </>
              ) : null}
              {props.checkout.brandingCents !== null ? (
                <input type="hidden" name="brandingRemoval" value="true" />
              ) : null}
              <Button type="submit" className="w-full">
                {confirmLabel}
              </Button>
            </form>
          ) : isPaidPlanId(props.planId) ? (
            <Button type="button" asChild>
              <a href={checkoutPath({ plan: props.planId })}>{confirmLabel}</a>
            </Button>
          ) : (
            <Button type="button" disabled>
              {confirmLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function FreeDowngradeDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  cancelLabel?: string
}) {
  return <PlanDowngradeDialog {...props} planId="free" planName="Free" />
}
