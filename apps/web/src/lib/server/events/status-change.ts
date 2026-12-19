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
  // Older updates do not identify a timeline row. Never suppress a
  // separate resolution just because it has the same wording.
  return undefined
}
