import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { workflowRecipientsQuery } from '@/lib/client/queries/channel-accounts'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { routingMessages as R } from '../routing-messages'

export function InboundAddressPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const t = useIntl().formatMessage
  const canManage = useCanOpenSettingsPage('/admin/settings/channels/email')
  const { data: options, isError, isPending } = useQuery(workflowRecipientsQuery())
  const row = options?.find((item) => item.address === value)
  const unavailable = !!(value && options && !row)
  const hint = isError
    ? t(R.addressesError)
    : unavailable
      ? t(R.removed)
      : !isPending && !options?.length
        ? t(canManage ? R.noAddress : R.askAddress)
        : row && !row.replyFrom
          ? t(R.notSent)
          : row?.replyFrom
            ? t(row.byAddress && !row.permitted ? R.verify : R.send, { address: row.replyFrom })
            : null
  return (
    <div className="min-w-0 space-y-2">
      <Select value={value} onValueChange={onChange} disabled={!options?.length}>
        <SelectTrigger
          size="sm"
          aria-label={t(R.received)}
          aria-invalid={unavailable}
          className="w-full min-w-0"
        >
          <SelectValue placeholder={t(R.choose)}>
            {value ? (
              <bdi dir="ltr" className="block truncate">
                {value}
              </bdi>
            ) : null}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options?.map(({ address }) => (
            <SelectItem key={address} value={address}>
              <bdi dir="ltr" className="[overflow-wrap:anywhere]">
                {address}
              </bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
        {hint && <p className={unavailable || isError ? 'text-warning' : undefined}>{hint}</p>}
        {canManage && (
          <Link
            to="/admin/settings/channels/email"
            className="underline underline-offset-4 hover:text-foreground"
          >
            {t(R.manage)}
          </Link>
        )}
      </div>
    </div>
  )
}
