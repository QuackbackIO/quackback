import { FormattedMessage } from 'react-intl'
import { Avatar } from '@/components/ui/avatar'
import { useFormatNumber } from '@/components/ui/format-number'
import { usePageLocale } from '@/components/ui/local-date'
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import { AnalyticsEmpty } from './analytics-empty'
import { formatResponseTime } from './analytics-constants'
import type { TeammatePerformance } from '@/lib/server/domains/analytics/teammate-performance'

/** Per-teammate support workload: conversations handled with median first
 *  response and median time to close. Rows arrive sorted by handled desc. */
export function AnalyticsTeammatePerformance({ teammates }: { teammates: TeammatePerformance[] }) {
  const formatNumber = useFormatNumber()
  const locale = usePageLocale()
  if (teammates.length === 0) {
    return (
      <AnalyticsEmpty
        message={
          <FormattedMessage
            id="admin.analytics.teammatePerformance.empty"
            defaultMessage="No assigned conversations in this period"
          />
        }
      />
    )
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>
            <FormattedMessage
              id="admin.analytics.teammatePerformance.teammate"
              defaultMessage="Teammate"
            />
          </TableHead>
          <TableHead className="text-end">
            <FormattedMessage
              id="admin.analytics.teammatePerformance.conversations"
              defaultMessage="Conversations"
            />
          </TableHead>
          <TableHead className="text-end">
            <FormattedMessage
              id="admin.analytics.teammatePerformance.medianFirstResponse"
              defaultMessage="Median first response"
            />
          </TableHead>
          <TableHead className="text-end">
            <FormattedMessage
              id="admin.analytics.teammatePerformance.medianTimeToClose"
              defaultMessage="Median time to close"
            />
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {teammates.map((t) => (
          <TableRow key={t.agentId}>
            <TableCell>
              <div className="flex items-center gap-2">
                <Avatar
                  src={t.avatarUrl}
                  name={t.displayName}
                  className="size-5 shrink-0 text-xs"
                />
                <span dir="auto" className="truncate font-medium">
                  {t.displayName}
                </span>
              </div>
            </TableCell>
            <TableCell className="text-end tabular-nums">{formatNumber(t.handled)}</TableCell>
            <TableCell className="text-end tabular-nums">
              {formatResponseTime(t.medianFirstResponseMinutes, locale)}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {formatResponseTime(t.medianCloseMinutes, locale)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
