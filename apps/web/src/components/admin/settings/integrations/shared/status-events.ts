/**
 * The status page events a chat integration (Slack, Discord, Teams, ntfy) can
 * post, as rows for its event list. One list, so every integration offers the
 * same events under the same words.
 */
import { useMemo } from 'react'
import { useIntl, type MessageDescriptor } from 'react-intl'
import type { EventConfig } from './notification-channel-router'

interface StatusEventRow {
  id: EventConfig['id']
  label: MessageDescriptor
  shortLabel: MessageDescriptor
  description: MessageDescriptor
}

const GROUP: MessageDescriptor = { id: 'admin.nav.status', defaultMessage: 'Status' }

/** Each status event a chat integration can post, in the order they are listed. */
export const STATUS_EVENT_ROWS: readonly StatusEventRow[] = [
  {
    id: 'status.incident_created',
    label: {
      id: 'admin.integrations.statusEvents.incidentCreated.label',
      defaultMessage: 'Incident posted',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.incidentCreated.short',
      defaultMessage: 'Incident',
    },
    description: {
      id: 'admin.integrations.statusEvents.incidentCreated.description',
      defaultMessage: 'When an incident is posted on the status page',
    },
  },
  {
    id: 'status.incident_updated',
    label: {
      id: 'admin.integrations.statusEvents.incidentUpdated.label',
      defaultMessage: 'Incident updated',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.incidentUpdated.short',
      defaultMessage: 'Update',
    },
    description: {
      id: 'admin.integrations.statusEvents.incidentUpdated.description',
      defaultMessage: 'When an incident gets an update, including when it is resolved',
    },
  },
  {
    id: 'status.maintenance_scheduled',
    label: {
      id: 'admin.integrations.statusEvents.maintenanceScheduled.label',
      defaultMessage: 'Maintenance scheduled',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.maintenanceScheduled.short',
      defaultMessage: 'Scheduled',
    },
    description: {
      id: 'admin.integrations.statusEvents.maintenanceScheduled.description',
      defaultMessage: 'When maintenance is scheduled on the status page',
    },
  },
  {
    id: 'status.maintenance_started',
    label: {
      id: 'admin.integrations.statusEvents.maintenanceStarted.label',
      defaultMessage: 'Maintenance started',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.maintenanceStarted.short',
      defaultMessage: 'Started',
    },
    description: {
      id: 'admin.integrations.statusEvents.maintenanceStarted.description',
      defaultMessage: 'When scheduled maintenance begins',
    },
  },
  {
    id: 'status.maintenance_completed',
    label: {
      id: 'admin.integrations.statusEvents.maintenanceCompleted.label',
      defaultMessage: 'Maintenance completed',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.maintenanceCompleted.short',
      defaultMessage: 'Completed',
    },
    description: {
      id: 'admin.integrations.statusEvents.maintenanceCompleted.description',
      defaultMessage: 'When scheduled maintenance ends',
    },
  },
  {
    id: 'status.component_changed',
    label: {
      id: 'admin.integrations.statusEvents.componentChanged.label',
      defaultMessage: 'Service status changed',
    },
    shortLabel: {
      id: 'admin.integrations.statusEvents.componentChanged.short',
      defaultMessage: 'Service',
    },
    description: {
      id: 'admin.integrations.statusEvents.componentChanged.description',
      defaultMessage: 'When someone sets a service status by hand or through the API',
    },
  },
]

/** The status events as event-list rows in the viewer's language, grouped under Status. */
export function useStatusEventConfigs(): EventConfig[] {
  const intl = useIntl()
  return useMemo(() => {
    const group = intl.formatMessage(GROUP)
    return STATUS_EVENT_ROWS.map((row) => ({
      id: row.id,
      label: intl.formatMessage(row.label),
      shortLabel: intl.formatMessage(row.shortLabel),
      description: intl.formatMessage(row.description),
      group,
    }))
  }, [intl])
}
