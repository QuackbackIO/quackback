import { Link } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { TimeAgo } from '@/components/ui/time-ago'
import { IMPACT_STYLE, IMPACT_LABEL, LIFECYCLE_LABEL } from './status-colors'
import { formatUtcTime } from './status-incident-timing'
import type { StatusIncidentId, StatusComponentId } from '@quackback/ids'
import type { StatusIncidentImpact } from '@/lib/server/domains/status'
import type { LifecycleStatus } from './status-colors'

export interface StatusIncidentCardData {
  id: StatusIncidentId
  kind?: 'incident' | 'maintenance'
  title: string
  status: LifecycleStatus
  impact: StatusIncidentImpact
  /** When it began; a monitor's incident starts when the outage was detected. */
  startedAt?: string
  /** When it was posted on the page. */
  postedAt?: string
  /** When the next update is promised; null or absent when none is. */
  nextUpdateAt?: string | null
  affectedComponents: Array<{ id: StatusComponentId; name: string }>
  updates: Array<{ id: string; body: string; createdAt: string }>
}

interface StatusIncidentCardProps {
  incident: StatusIncidentCardData
  className?: string
}

/** Two stamps a minute or more apart: detection came before the post. */
function startedBeforePosted(startedAt: string, postedAt: string): boolean {
  return Date.parse(postedAt) - Date.parse(startedAt) >= 60_000
}

/** Banner-headed card for active incidents / in-progress maintenance — the
 *  incident doubles as the page's status banner: an impact-tinted header
 *  strip with the title + lifecycle label, then the latest update excerpt,
 *  when it was posted (and detected, when that came first), the promised
 *  next update, and affected-component chips in the body. The whole card is
 *  one link to the incident page. */
export function StatusIncidentCard({ incident, className }: StatusIncidentCardProps) {
  const intl = useIntl()
  const impactStyle = IMPACT_STYLE[incident.impact]
  // `updates` arrives oldest-first from the server; the excerpt wants the latest.
  const latestUpdate = incident.updates[incident.updates.length - 1]
  const timing =
    incident.kind === 'incident' && incident.postedAt && incident.startedAt
      ? startedBeforePosted(incident.startedAt, incident.postedAt)
        ? intl.formatMessage(
            {
              id: 'portal.status.incidentCard.postedStarted',
              defaultMessage: 'Posted {posted} UTC · started {started} UTC',
            },
            {
              posted: formatUtcTime(incident.postedAt, intl.locale),
              started: formatUtcTime(incident.startedAt, intl.locale),
            }
          )
        : intl.formatMessage(
            { id: 'portal.status.incidentCard.posted', defaultMessage: 'Posted {posted} UTC' },
            { posted: formatUtcTime(incident.postedAt, intl.locale) }
          )
      : null

  return (
    <Link
      to="/status/$incidentId"
      params={{ incidentId: incident.id }}
      className={cn(
        'group block overflow-hidden rounded-lg border border-border/50 bg-card shadow-xs',
        'transition-colors hover:border-border',
        className
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 px-4 py-2.5',
          impactStyle.solid
        )}
      >
        <h3 className="written text-sm font-semibold">{incident.title}</h3>
        <span className="text-[11px] font-semibold tracking-wide uppercase">
          {intl.formatMessage(LIFECYCLE_LABEL[incident.status])}
        </span>
      </div>
      <div className="px-4 py-3">
        {/* Bodies are plain text typed into a textarea: keep the author's
            line breaks, still within the two-line clamp. */}
        {latestUpdate && (
          <p className="written line-clamp-2 max-w-[75ch] text-[13px] whitespace-pre-line text-muted-foreground">
            {latestUpdate.body}
          </p>
        )}
        {(timing || incident.nextUpdateAt) && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            {timing}
            {timing && incident.nextUpdateAt && ' · '}
            {incident.nextUpdateAt &&
              intl.formatMessage(
                {
                  id: 'portal.status.incidentCard.nextUpdate',
                  defaultMessage: 'Next update by {time} UTC',
                },
                { time: formatUtcTime(incident.nextUpdateAt, intl.locale) }
              )}
          </p>
        )}
        <div
          className={cn(
            'flex flex-wrap items-center gap-2 text-xs text-muted-foreground',
            (latestUpdate || timing || incident.nextUpdateAt) && 'mt-2.5'
          )}
        >
          {incident.affectedComponents.map((component) => (
            <span
              key={component.id}
              className="written inline-flex items-center gap-1.5 rounded-full bg-muted/60 px-2 py-0.5 font-medium"
            >
              {component.name}
            </span>
          ))}
          {incident.affectedComponents.length > 0 && <span>&middot;</span>}
          <span>{intl.formatMessage(IMPACT_LABEL[incident.impact])}</span>
          {latestUpdate && (
            <>
              <span>&middot;</span>
              <span>
                {intl.formatMessage({
                  id: 'portal.status.incidentCard.lastUpdate',
                  defaultMessage: 'Last update',
                })}{' '}
                <TimeAgo date={latestUpdate.createdAt} className="inline" />
              </span>
            </>
          )}
          <span className="ms-auto font-medium text-foreground underline-offset-2 group-hover:underline">
            {intl.formatMessage({
              id: 'portal.status.incidentCard.view',
              defaultMessage: 'View incident',
            })}
          </span>
        </div>
      </div>
    </Link>
  )
}
