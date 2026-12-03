/**
 * The line about a monitor's open incident: Not posted with its deadline
 * ("Posts in 5 min, at 09:51, unless someone acts."), or posted, each with a
 * way to open it. Nothing when the monitor has no open downtime. Not posted is
 * plain text, never a red pill; the deadline is amber.
 */
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { cn } from '@/lib/shared/utils'
import type { StatusMonitorHealth } from '@/lib/client/queries/status'
import { durationLabel } from './monitor-labels'

export function MonitorIncidentLine({
  downtime,
  now = Date.now(),
  className,
}: {
  downtime: StatusMonitorHealth['openDowntime']
  now?: number
  className?: string
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  if (!downtime) return null

  const posted = downtime.state === 'posted'
  const deadline = !posted && downtime.postAt ? new Date(downtime.postAt).getTime() : null
  return (
    <div
      data-monitor-incident-line=""
      className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-xs', className)}
    >
      <span className="text-muted-foreground">
        {posted
          ? intl.formatMessage({
              id: 'admin.status.monitors.incident.posted',
              defaultMessage: 'Incident posted.',
            })
          : intl.formatMessage({
              id: 'admin.status.monitors.incident.notPosted',
              defaultMessage: 'Incident not posted.',
            })}
      </span>
      {deadline !== null && (
        <span className="text-warning">
          {intl.formatMessage(
            {
              id: 'admin.status.monitors.incident.deadline',
              defaultMessage: 'Posts in {duration}, at {time}, unless someone acts.',
            },
            {
              duration: durationLabel(intl, Math.max(0, deadline - now)),
              time: formatDate(new Date(deadline), { hour: '2-digit', minute: '2-digit' }),
            }
          )}
        </span>
      )}
      {!downtime.incidentId && (
        <Button variant="outline" size="sm" className="ml-auto h-7" asChild>
          <Link to="/admin/status/incidents/$incidentId" params={{ incidentId: downtime.id }}>
            {intl.formatMessage({
              id: 'admin.status.monitors.incident.open',
              defaultMessage: 'Open incident',
            })}
          </Link>
        </Button>
      )}
      {downtime.incidentId && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-7"
          onClick={() =>
            void navigate({
              to: '.',
              search: (prev: Record<string, unknown>) => ({
                ...prev,
                incident: downtime.incidentId!,
              }),
            })
          }
        >
          {intl.formatMessage({
            id: 'admin.status.monitors.incident.open',
            defaultMessage: 'Open incident',
          })}
        </Button>
      )}
    </div>
  )
}
