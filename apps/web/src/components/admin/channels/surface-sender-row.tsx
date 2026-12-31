/**
 * "Sent from" on the settings page of a product that emails people, so whoever
 * manages it sees the address before anything goes out. Chosen on Settings →
 * Email; this only shows it, with a way there for someone who may change it.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { surfaceSenderQuery } from '@/lib/client/queries/channel-accounts'
import { useHasPermission } from '@/lib/client/hooks/use-root-context'
import {
  EMAIL_SENDING_PERMISSION,
  type ProductSenderSurface,
} from '@/lib/shared/email-sending-permissions'

/**
 * The Send from card's anchor on Settings → Email, where "Change" lands. The
 * card carries the same id (see `WorkspaceEmailSettings`).
 */
export const SEND_FROM_ANCHOR = 'send-from'

/**
 * The From a kind of email goes out under now, or null while unknown. For a
 * card that shows nothing without one; read from here rather than from the
 * query module, so product settings pages share one chunk for it.
 */
export function useSurfaceSender(surface: ProductSenderSurface): string | null {
  return useQuery(surfaceSenderQuery(surface)).data?.from ?? null
}

export function SurfaceSenderRow({ surface }: { surface: ProductSenderSurface }) {
  const { data } = useQuery(surfaceSenderQuery(surface))
  const canChange = useHasPermission(EMAIL_SENDING_PERMISSION)
  const intl = useIntl()
  if (!data?.from) return null
  return (
    <SettingRow
      label={intl.formatMessage({
        id: 'admin.shell.senderRow.sentFrom',
        defaultMessage: 'Sent from',
      })}
      // The address as written: a name and an email, kept left to right.
      description={<span dir="auto">{data.from}</span>}
      control={
        canChange ? (
          <Button variant="ghost" size="sm" className="-me-3" asChild>
            <Link to="/admin/settings/email" search={{ tab: 'sender' }} hash={SEND_FROM_ANCHOR}>
              <FormattedMessage id="admin.shell.senderRow.change" defaultMessage="Change" />
            </Link>
          </Button>
        ) : null
      }
    />
  )
}
