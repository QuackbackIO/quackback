/**
 * Status event -> status workflow trigger. The status subject's triggers are
 * keyed to a monitor or an incident, never a conversation, so they map here
 * rather than in event-trigger.ts's conversation switch, and run through
 * status-dispatcher.ts.
 *
 * Each trigger fires once per change of state:
 *
 * - `status.monitor_down` for every confirmed Down, posted or not, hidden
 *   monitors included (a team event).
 * - `status.monitor_up` only when something recovered: a new monitor's first
 *   Up carries no downtime and is not a recovery.
 * - `status.incident_posted` for an incident (never a maintenance window) as
 *   it goes up on the status page, whoever posted it.
 * - `status.incident_resolved` when an incident's update moves it to
 *   Resolved, not for a further update on one already resolved.
 *
 * Service actors (the prober, the escalation sweep, auto-resolve) start
 * status workflows. A workflow's own incident update does not: its event
 * names the workflow as its source (WORKFLOW_EVENT_SOURCE), and without that
 * rule a workflow on "Incident resolved" that reopens and resolves again
 * would run for ever. Down and Up come only from checks, and a post only
 * from "Monitor went down", so nothing else a status step does can start
 * one again.
 */
import type { StatusComponentId, StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import type { EventData } from '@/lib/server/events/types'
import type { StatusTriggerType } from '@/lib/shared/workflow-trigger-types'

export interface StatusTrigger {
  triggerType: StatusTriggerType
  /** The event as delivered: a chat step posts it as the channel would see it. */
  event: EventData
  /** The monitors it is about (an incident's affected services). Empty when
   *  the event does not name them and they are read at dispatch. */
  componentIds: StatusComponentId[]
  downtimeId: StatusMonitorDowntimeId | null
  incidentId: StatusIncidentId | null
}

type Payload = Record<string, unknown>

/** The source a status workflow's own incident update is written with. */
export const WORKFLOW_EVENT_SOURCE = 'workflow'

/** Whether a status workflow wrote this event (its source survives delivery as the display name). */
function writtenByWorkflow(event: EventData): boolean {
  const actor = event.actor as { displayName?: string; service?: string } | undefined
  return actor?.displayName === WORKFLOW_EVENT_SOURCE || actor?.service === WORKFLOW_EVENT_SOURCE
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

export function statusEventToWorkflowTrigger(event: EventData): StatusTrigger | null {
  const data = (event.data ?? {}) as unknown as Payload
  const type = event.type as string
  switch (type) {
    case 'status.monitor_down':
    case 'status.monitor_up': {
      const componentId = str(data.componentId)
      const downtimeId = str(data.downtimeId)
      if (!componentId || !downtimeId) return null
      return {
        triggerType: type,
        event,
        componentIds: [componentId as StatusComponentId],
        downtimeId: downtimeId as StatusMonitorDowntimeId,
        incidentId: (str(data.incidentId) as StatusIncidentId | null) ?? null,
      }
    }
    case 'status.incident_created': {
      const incident = (data.incident ?? {}) as Payload
      const incidentId = str(incident.id)
      if (!incidentId || incident.kind !== 'incident') return null
      return {
        triggerType: 'status.incident_posted',
        event,
        componentIds: strings(incident.componentIds) as StatusComponentId[],
        downtimeId: null,
        incidentId: incidentId as StatusIncidentId,
      }
    }
    case 'status.incident_updated': {
      const incidentId = str(data.incidentId)
      if (!incidentId || data.kind !== 'incident' || data.status !== 'resolved') return null
      if (data.previousStatus === 'resolved' || writtenByWorkflow(event)) return null
      return {
        triggerType: 'status.incident_resolved',
        event,
        componentIds: [],
        downtimeId: null,
        incidentId: incidentId as StatusIncidentId,
      }
    }
    default:
      return null
  }
}
