/**
 * What a chat integration (Slack, Discord, Teams, ntfy) says about a status
 * page event. Status payloads carry ids, not the words a message needs, so the
 * notice is read here, through the public status page's own projection: an
 * anonymous viewer's view of the incident, so a service gated to some
 * segments, or hidden by the plan, never reaches a channel. Nothing is said
 * while the status page is unpublished, or about an incident the page no
 * longer shows. The builders stay pure and shape the notice per platform.
 */
import { db, eq, and, statusComponents } from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import { getStatusSettings } from '@/lib/server/domains/settings/settings.status'
import { getPublicStatusIncident } from '@/lib/server/domains/status/status.public'
import { planVisibleComponentIds } from '@/lib/server/domains/status/status.projection'
import { publicNameOf } from '@/lib/server/domains/status/status.monitor-draft'
import {
  STATUS_COMPONENT_STATUS_LABELS,
  STATUS_IMPACT_LABELS,
  statusLifecycleLabel,
} from '@/lib/server/domains/status/status.labels'
import type {
  PublicStatusIncident,
  StatusComponentStatus,
} from '@/lib/server/domains/status/status.types'
import { canViewStatusComponent, componentReadFilter } from '@/lib/server/policy/status'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { isStatusPagePublished } from '@/lib/shared/status-settings'
import { isStatusNoticeEvent, type StatusNotice } from './chat-status-notice'

const WINDOW_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'short',
})

function formatWindow(start: Date | null, end: Date | null): string | null {
  if (!start) return null
  return end
    ? `${WINDOW_FORMAT.format(start)} to ${WINDOW_FORMAT.format(end)} UTC`
    : `From ${WINDOW_FORMAT.format(start)} UTC`
}

function componentLabel(status: string): string {
  return STATUS_COMPONENT_STATUS_LABELS[status as StatusComponentStatus] ?? status
}

/** Whether the status page is live, the same gate its public reads apply. */
async function pageIsPublished(): Promise<boolean> {
  const [flag, settings] = await Promise.all([isFeatureEnabled('statusPage'), getStatusSettings()])
  return isStatusPagePublished({ statusPage: flag }, settings)
}

/**
 * The name an anonymous viewer of the status page reads for this service, or
 * null when they don't see it.
 */
async function publicComponentName(id: string): Promise<string | null> {
  const component = await db.query.statusComponents.findFirst({
    where: and(eq(statusComponents.id, id as StatusComponentId), componentReadFilter('public')),
    columns: { id: true, segmentIds: true, name: true, publicName: true },
  })
  if (!component || !canViewStatusComponent(ANONYMOUS_ACTOR, component)) return null
  const shown = await planVisibleComponentIds()
  return shown === null || shown.includes(component.id) ? publicNameOf(component) : null
}

function publicIncident(id: string): Promise<PublicStatusIncident | null> {
  return getPublicStatusIncident(ANONYMOUS_ACTOR, id as StatusIncidentId)
}

function incidentNotice(
  incident: PublicStatusIncident,
  fields: Pick<StatusNotice, 'tone' | 'headline' | 'state' | 'update'> & {
    window?: string | null
  }
): StatusNotice {
  return {
    ...fields,
    title: incident.title,
    impact:
      incident.kind === 'incident' && incident.impact !== 'none'
        ? STATUS_IMPACT_LABELS[incident.impact]
        : null,
    services: incident.affectedComponents.map((c) => c.name),
    window: fields.window ?? null,
    path: `/status/${incident.id}`,
  }
}

/** The body of the incident's latest update with this status, if any. */
function lastUpdateBody(incident: PublicStatusIncident, status: string): string | null {
  return incident.updates.findLast((u) => u.status === status)?.body ?? null
}

/**
 * The notice for a status event, or null when the event says nothing in chat:
 * not a status event, the page is unpublished, or the incident or service is
 * not on the public page. Lifecycle words and update text come from the event
 * itself where it carries them, since the incident may have moved on by the
 * time it is delivered.
 */
export async function loadStatusNotice(event: EventData): Promise<StatusNotice | null> {
  if (!isStatusNoticeEvent(event.type)) return null
  // A maintenance update is announced by the window's own started and
  // completed events; posting the update too would say the same thing twice.
  if (event.type === 'status.incident_updated' && event.data.kind !== 'incident') return null

  if (!(await pageIsPublished())) return null

  switch (event.type) {
    case 'status.component_changed': {
      // The event carries the Friendly name, for the team; chat is public.
      const { componentId, previousStatus, status } = event.data
      const componentName = await publicComponentName(componentId)
      if (componentName === null) return null
      return {
        tone: 'service',
        headline: 'Service status changed',
        title: componentName,
        state: `${componentLabel(previousStatus)} → ${componentLabel(status)}`,
        impact: null,
        update: null,
        services: [componentName],
        window: null,
        path: '/status',
      }
    }

    case 'status.incident_created':
    case 'status.maintenance_scheduled': {
      const incident = await publicIncident(event.data.incident.id)
      if (!incident) return null
      const maintenance = event.type === 'status.maintenance_scheduled'
      return incidentNotice(incident, {
        tone: maintenance ? 'maintenance' : 'incident',
        headline: maintenance ? 'Maintenance scheduled' : 'New incident',
        state: statusLifecycleLabel(event.data.incident.status),
        update: incident.updates[0]?.body ?? null,
        window: maintenance
          ? formatWindow(incident.scheduledStartAt, incident.scheduledEndAt)
          : null,
      })
    }

    case 'status.incident_updated': {
      const incident = await publicIncident(event.data.incidentId)
      if (!incident) return null
      const resolved = event.data.status === 'resolved'
      return incidentNotice(incident, {
        tone: resolved ? 'resolved' : 'update',
        headline: resolved ? 'Incident resolved' : 'Incident update',
        state: statusLifecycleLabel(event.data.status),
        update: event.data.body || null,
      })
    }

    case 'status.maintenance_started':
    case 'status.maintenance_completed': {
      const incident = await publicIncident(event.data.incidentId)
      if (!incident) return null
      const status = event.type === 'status.maintenance_started' ? 'in_progress' : 'completed'
      return incidentNotice(incident, {
        tone: status === 'completed' ? 'resolved' : 'maintenance',
        headline: status === 'completed' ? 'Maintenance completed' : 'Maintenance started',
        state: statusLifecycleLabel(status),
        update: lastUpdateBody(incident, status),
      })
    }
  }
}
