/**
 * When an incident or maintenance window happened, as the public detail page
 * and history state it. Times are UTC, matching the update timeline.
 *
 * A maintenance window is dated by its window, not by when someone created
 * it: before it starts the page says when it is scheduled for, and once it
 * has started it says when it actually started.
 *
 * An incident says when it started, and when it was posted if that was a
 * minute or more later (a monitor's outage is stamped when it was detected);
 * once resolved, the time range and how long it lasted.
 */
import { useIntl } from 'react-intl'
import type { LifecycleStatus } from './status-colors'

export interface StatusIncidentTimingData {
  kind: 'incident' | 'maintenance'
  status: LifecycleStatus
  /** When it began; a monitor's incident starts when the outage was detected. */
  startedAt: string
  scheduledStartAt: string | null
  scheduledEndAt: string | null
  resolvedAt?: string | null
  /** When it was posted on the page. */
  postedAt?: string
}

const TIME: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'UTC',
}

const SHORT_DAY: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
}

/** "09:41", in UTC. */
export function formatUtcTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, TIME)
}

/** "1 Dec, 09:41", in UTC. */
function formatUtcDayTime(iso: string, locale: string): string {
  const date = new Date(iso)
  return `${date.toLocaleDateString(locale, SHORT_DAY)}, ${date.toLocaleTimeString(locale, TIME)}`
}

/** "23 min", "2 hr 5 min", "3 days 4 hr", for the locale. */
export function formatDuration(ms: number, locale: string): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const unit = (value: number, name: 'day' | 'hour' | 'minute') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'short' }).format(value)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return hours > 0 ? `${unit(days, 'day')} ${unit(hours, 'hour')}` : unit(days, 'day')
  if (hours > 0)
    return mins > 0 ? `${unit(hours, 'hour')} ${unit(mins, 'minute')}` : unit(hours, 'hour')
  return unit(mins, 'minute')
}

const DAY: Intl.DateTimeFormatOptions = {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
}

/** "Monday, October 12 · 14:00 – 16:00 UTC", the start alone when there is no
 *  end, and the end's day too when the window crosses midnight UTC. */
export function formatMaintenanceWindow(
  startIso: string | null,
  endIso: string | null,
  locale: string
): string {
  if (!startIso) return ''
  const start = new Date(startIso)
  const startLabel = `${start.toLocaleDateString(locale, DAY)} · ${start.toLocaleTimeString(locale, TIME)}`
  if (!endIso) return `${startLabel} UTC`
  const end = new Date(endIso)
  const endTime = end.toLocaleTimeString(locale, TIME)
  if (start.toISOString().slice(0, 10) === end.toISOString().slice(0, 10)) {
    return `${startLabel} – ${endTime} UTC`
  }
  return `${startLabel} – ${end.toLocaleDateString(locale, DAY)} · ${endTime} UTC`
}

/** The date history files a row under: when it started. For a maintenance
 *  window that is its real start, which an early start puts before the
 *  planned one (the server's history order reads the same column). */
export function statusIncidentDate(incident: StatusIncidentTimingData): string {
  return incident.startedAt
}

export function StatusIncidentTiming({ incident }: { incident: StatusIncidentTimingData }) {
  const intl = useIntl()
  const windowLabel = formatMaintenanceWindow(
    incident.scheduledStartAt,
    incident.scheduledEndAt,
    intl.locale
  )

  if (incident.kind === 'maintenance' && incident.status === 'scheduled' && windowLabel) {
    return (
      <span className="text-xs text-muted-foreground">
        {incident.scheduledEndAt
          ? intl.formatMessage(
              {
                id: 'portal.status.incidentDetail.scheduledFor',
                defaultMessage: 'Scheduled for {window}',
              },
              { window: windowLabel }
            )
          : intl.formatMessage(
              { id: 'portal.status.incidentDetail.starts', defaultMessage: 'Starts {date}' },
              { date: windowLabel }
            )}
      </span>
    )
  }

  if (incident.kind === 'incident' && incident.resolvedAt) {
    const start = incident.startedAt
    const end = incident.resolvedAt
    const sameDay = start.slice(0, 10) === end.slice(0, 10)
    return (
      <span className="text-xs text-muted-foreground">
        {intl.formatMessage(
          {
            id: 'portal.status.incidentDetail.resolvedRange',
            defaultMessage: '{start} to {end} UTC · lasted {duration}',
          },
          {
            start: formatUtcDayTime(start, intl.locale),
            end: sameDay ? formatUtcTime(end, intl.locale) : formatUtcDayTime(end, intl.locale),
            duration: formatDuration(Date.parse(end) - Date.parse(start), intl.locale),
          }
        )}
      </span>
    )
  }

  const postedLater =
    incident.kind === 'incident' &&
    incident.postedAt !== undefined &&
    Date.parse(incident.postedAt) - Date.parse(incident.startedAt) >= 60_000

  const started =
    new Date(incident.startedAt).toLocaleString(intl.locale, {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      ...TIME,
    }) + ' UTC'

  return (
    <>
      <span className="text-xs text-muted-foreground">
        {intl.formatMessage(
          { id: 'portal.status.incidentDetail.started', defaultMessage: 'Started {date}' },
          { date: started }
        )}
        {postedLater &&
          ` · ${intl.formatMessage(
            { id: 'portal.status.incidentDetail.posted', defaultMessage: 'posted {time} UTC' },
            { time: formatUtcTime(incident.postedAt!, intl.locale) }
          )}`}
      </span>
      {incident.kind === 'maintenance' && windowLabel && (
        <span className="text-xs text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'portal.status.incidentDetail.scheduledWindow',
              defaultMessage: 'Scheduled window: {window}',
            },
            { window: windowLabel }
          )}
        </span>
      )}
    </>
  )
}
