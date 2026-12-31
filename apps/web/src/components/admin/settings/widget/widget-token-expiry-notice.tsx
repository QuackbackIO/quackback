import { FormattedMessage } from 'react-intl'
import { isRecentTokenExpiryWarning } from '@/lib/shared/widget/token-expiry'

/**
 * One line under the signing secret while identity tokens without a sound
 * expiry are still arriving. Says what to set and in which unit, because an
 * expiry written in milliseconds is the usual cause.
 */
export function WidgetTokenExpiryNotice({
  warning,
  now,
}: {
  warning: { at: string } | null | undefined
  now?: Date
}) {
  if (!isRecentTokenExpiryWarning(warning, now)) return null
  return (
    <p className="mt-3 text-xs text-muted-foreground" data-testid="token-expiry-notice">
      <FormattedMessage
        id="admin.settings.widget.signingSecret.tokenExpiryNotice"
        defaultMessage="Some recent identity tokens had no expiry, or one more than a day away. Set the expiry a few minutes ahead, in seconds."
      />
    </p>
  )
}
