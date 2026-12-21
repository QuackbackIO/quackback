import { useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import { formatUsd } from '@/lib/shared/format-usd'
import { priceUnit } from './billing-words'

export function ScheduledDowngradeNotice(props: {
  catalogue: BillingCatalogue
  currentName: string
  canManage: boolean
}) {
  const intl = useIntl()
  const format = useLocalDateFormatter()
  const [open, setOpen] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const { catalogue, currentName, canManage } = props
  const pending = catalogue.scheduledDowngrade
  if (!pending) return null
  const target = catalogue.plans.find((plan) => plan.id === pending.planId)
  const annual = pending.billingPeriod === 'annual'
  const unit = priceUnit(intl, annual ? 'year' : 'mo')
  const date =
    format(pending.effectiveAt, { year: 'numeric', month: 'short', day: 'numeric' }) ||
    pending.effectiveAt
  const plan = target?.name ?? pending.planId
  const keep = intl.formatMessage(
    {
      id: 'admin.settings.workspace.billingSettings.keepCurrent',
      defaultMessage: 'Keep {plan}',
    },
    { plan: currentName }
  )
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/30 px-6 py-4 text-sm">
      <div className="min-w-0 space-y-1">
        <p className="font-medium">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.scheduledPlan"
            defaultMessage="{plan} starts on {date}"
            values={{ plan, date }}
          />
        </p>
        {target ? (
          <p className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.billingSettings.scheduledPrice"
              defaultMessage="Plan price {price}/{unit} before taxes and credits."
              values={{
                price: formatUsd(annual ? target.priceYearlyCents : target.priceMonthlyCents, 2),
                unit,
              }}
            />
            {pending.brandingRemoval ? (
              <span className="block">
                <FormattedMessage
                  id="admin.settings.workspace.checkoutBuilder.removeBranding"
                  defaultMessage="Remove Quackback branding"
                />
                {' · '}
                {formatUsd(
                  annual
                    ? catalogue.brandingRemoval.annualCents
                    : catalogue.brandingRemoval.monthlyCents,
                  2
                )}
                /{unit}
              </span>
            ) : null}
          </p>
        ) : null}
        <p className="text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.billingSettings.scheduledChanges"
            defaultMessage="You keep {plan} until then. Cancel the downgrade before upgrading or changing add-ons."
            values={{ plan: currentName }}
          />
        </p>
      </div>
      {canManage ? (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
            {keep}
          </Button>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title={intl.formatMessage(
              {
                id: 'admin.settings.workspace.billingSettings.keepTitle',
                defaultMessage: 'Cancel the downgrade to {plan}?',
              },
              { plan }
            )}
            description={intl.formatMessage(
              {
                id: 'admin.settings.workspace.billingSettings.keepRenewal',
                defaultMessage:
                  '{plan} will renew on {date}. This also cancels any add-on scheduled with the downgrade.',
              },
              { plan: currentName, date }
            )}
            confirmLabel={keep}
            onConfirm={() => form.current?.requestSubmit()}
          />
          <form ref={form} method="post" action="/api/billing/session" hidden>
            <input type="hidden" name="action" value="keep-plan" />
            <input type="hidden" name="revision" value={pending.revision} />
          </form>
        </>
      ) : null}
    </div>
  )
}
