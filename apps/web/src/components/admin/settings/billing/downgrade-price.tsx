import { FormattedMessage, useIntl } from 'react-intl'
import type { BillingPeriod } from '@/lib/shared/billing/checkout-path'
import { formatUsd } from '@/lib/shared/format-usd'
import { priceUnit } from './billing-words'

export type DowngradePrices = {
  period: BillingPeriod
  planCents: number
  /** Only the add-on selected with this change. Existing add-ons can renew separately. */
  brandingCents: number | null
}

export function DowngradePrice({ period, planCents, brandingCents }: DowngradePrices) {
  const unit = priceUnit(useIntl(), period === 'annual' ? 'year' : 'mo')
  return (
    <p className="text-sm text-muted-foreground">
      <FormattedMessage
        id="admin.settings.workspace.billingSettings.scheduledPrice"
        defaultMessage="Plan price {price}/{unit} before taxes and credits."
        values={{ price: formatUsd(planCents, 2), unit }}
      />
      {brandingCents !== null ? (
        <span className="block">
          <FormattedMessage
            id="admin.settings.workspace.checkoutBuilder.removeBranding"
            defaultMessage="Remove Quackback branding"
          />
          {' · '}
          {formatUsd(brandingCents, 2)}/{unit}
        </span>
      ) : null}
    </p>
  )
}
