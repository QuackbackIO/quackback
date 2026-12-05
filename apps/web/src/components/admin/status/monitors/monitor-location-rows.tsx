/**
 * The monitor page's row per location, for a monitor checked from more than
 * one: where, what that location says, its last check and response time.
 */
import { useIntl } from 'react-intl'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import type { StatusMonitorDetail } from '@/lib/client/queries/status'
import { MonitorStatePill, latencyLabel } from './monitor-labels'
import { rootCauseText } from '@/components/admin/status/root-cause-text'

const TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }

export function MonitorLocationRows({
  locations,
}: {
  locations: NonNullable<StatusMonitorDetail['locations']>
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const head = 'px-3 py-2 text-start text-xs font-medium text-muted-foreground'
  return (
    <div className="overflow-x-auto rounded-lg border border-border/60" data-monitor-locations="">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border/60">
            <th className={head}>
              {intl.formatMessage({
                id: 'admin.status.monitors.page.location',
                defaultMessage: 'Location',
              })}
            </th>
            <th className={head}>
              {intl.formatMessage({
                id: 'admin.status.monitors.page.locationVerdict',
                defaultMessage: 'Says',
              })}
            </th>
            <th className={head}>
              {intl.formatMessage({
                id: 'admin.status.monitors.page.lastCheck',
                defaultMessage: 'Last check',
              })}
            </th>
            <th className={head}>
              {intl.formatMessage({
                id: 'admin.status.monitors.page.locationLatency',
                defaultMessage: 'Response',
              })}
            </th>
          </tr>
        </thead>
        <tbody>
          {locations.map((row) => (
            <tr
              key={row.sourceId}
              data-location={row.sourceId}
              className="border-b border-border/40 last:border-0"
            >
              <td className="px-3 py-2 font-medium">{row.label}</td>
              <td className="px-3 py-2">
                <MonitorStatePill state={row.verdict === 'unknown' ? 'pending' : row.verdict} />
                {row.verdict === 'down' && row.lastError && (
                  <span className="ms-2 text-xs text-muted-foreground">
                    {rootCauseText(intl, row.lastError)}
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-muted-foreground">
                {row.lastCheckedAt ? formatDate(new Date(row.lastCheckedAt), TIME) : ''}
              </td>
              <td className="px-3 py-2 text-muted-foreground">
                {latencyLabel(intl, row.lastLatencyMs)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
