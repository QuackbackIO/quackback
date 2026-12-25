/**
 * The line about a monitor's open incident: Not posted with its deadline
 * ("Posts in 5 min, at 09:51, unless someone acts.") or why it will not post by
 * itself, dismissed, or posted, each with a way to open it. Nothing when the
 * monitor has no open downtime. Not posted is plain text, never a red pill;
 * the deadline is amber. A hidden monitor's incident never posts and has no
 * incident page until it does, so it offers no way to open one.
 */
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { cn } from '@/lib/shared/utils'
import type { StatusMonitorHealth } from '@/lib/client/queries/status'
import { deadlineLine } from '../incidents/incident-labels'
import { useStatusAccess } from '../status-access'

/**
 * Whether the open incident still waits on someone: not posted, not dismissed,
 * and on a monitor that is on the status page (a hidden one never posts).
 */
export function incidentWaitsOnSomeone(
  downtime: NonNullable<StatusMonitorHealth['openDowntime']>,
  hidden: boolean
): boolean {
  return !hidden && downtime.state !== 'posted' && downtime.state !== 'dismissed'
}

export function MonitorIncidentLine({
  downtime,
  hidden = false,
  stale = false,
  now = Date.now(),
  className,
}: {
  downtime: StatusMonitorHealth['openDowntime']
  /** The monitor is hidden from the status page. */
  hidden?: boolean
  stale?: boolean
  now?: number
  className?: string
}) {
  const intl = useIntl()
  const { canPublish } = useStatusAccess()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  if (!downtime) return null

  const posted = downtime.state === 'posted'
  const dismissed = downtime.state === 'dismissed'
  // One wording with the Incidents page: the deadline, why it is held back, or
  // nothing for an incident that is dismissed or never posts by itself.
  const review = incidentWaitsOnSomeone(downtime, hidden)
  const deadline = !review || stale ? null : deadlineLine(intl, formatDate, downtime, now)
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
          : dismissed
            ? intl.formatMessage({
                id: 'admin.status.monitors.incident.dismissed',
                defaultMessage: 'Dismissed as Not an outage.',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.incident.notPosted',
                defaultMessage: 'Incident not posted.',
              })}
      </span>
      {deadline !== null && <span className="text-warning">{deadline}</span>}
      {canPublish && !downtime.incidentId && !hidden && (
        <Button variant={review ? 'default' : 'outline'} size="sm" className="ms-auto h-7" asChild>
          <Link to="/admin/status/incidents/$incidentId" params={{ incidentId: downtime.id }}>
            {review
              ? intl.formatMessage({
                  id: 'admin.status.monitors.incident.review',
                  defaultMessage: 'Review incident',
                })
              : intl.formatMessage({
                  id: 'admin.status.monitors.incident.open',
                  defaultMessage: 'Open incident',
                })}
          </Link>
        </Button>
      )}
      {canPublish && downtime.incidentId && (
        <Button
          variant="outline"
          size="sm"
          className="ms-auto h-7"
          onClick={() =>
            void navigate({
              to: '/admin/status/incidents/$incidentId',
              params: { incidentId: downtime.incidentId! },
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
