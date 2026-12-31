import type { EventData } from './types'

/** A queue retry preserves the event ID. A reconstructed dispatch may
 * have a different one even though it describes the same public change.
 * Keep individual resolutions distinct when an incident reopens. */
export function incidentChangeKey(event: EventData): string | undefined {
  if (
    event.type === 'status.incident_created' &&
    event.data.incident?.id &&
    event.data.incident.kind === 'incident'
  )
    return `posted:${event.data.incident.id}`
  if (
    event.type === 'status.incident_updated' &&
    event.data.kind === 'incident' &&
    event.data.updateId
  )
    return `update:${event.data.incidentId}:${event.data.updateId}`
  // A short recovery can reuse the downtime row. Distinguish the next
  // confirmation and the next recovery from replays of the first pair.
  // The legacy EventData union omits these monitor events.
  const type = event.type as string
  if (type === 'status.monitor_down' || type === 'status.monitor_up') {
    const data = event.data as { downtimeId?: string; confirmedAt?: string; endedAt?: string }
    const at = type === 'status.monitor_down' ? data?.confirmedAt : data?.endedAt
    const time = typeof at === 'string' ? Date.parse(at) : NaN
    if (data?.downtimeId && Number.isFinite(time)) return `${type}:${data.downtimeId}:${time}`
  }
  // The caller retains the event ID when a change cannot be identified.
  return undefined
}
