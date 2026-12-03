/**
 * Status-page event declarations. All are webhook-exposed; none are workflow
 * triggers. The two publish events, and an update posted with "Notify
 * subscribers", also drive the status-subscription notification path (its own
 * resolver), so notification is keyed 'status' for them. Status events carry
 * no board, so webhook board filters do not apply.
 */
import { decl } from './helpers'

const S = 'status_page'

export const statusIncidentCreated = decl(
  'status.incident_created',
  'status_incident',
  { webhook: true, notification: 'status' },
  S
)
export const statusIncidentUpdated = decl(
  'status.incident_updated',
  'status_incident',
  { webhook: true, notification: 'status' },
  S
)
export const statusMaintenanceScheduled = decl(
  'status.maintenance_scheduled',
  'status_incident',
  { webhook: true, notification: 'status' },
  S
)
export const statusMaintenanceStarted = decl(
  'status.maintenance_started',
  'status_incident',
  { webhook: true },
  S
)
export const statusMaintenanceCompleted = decl(
  'status.maintenance_completed',
  'status_incident',
  { webhook: true },
  S
)
export const statusComponentChanged = decl(
  'status.component_changed',
  'status_component',
  { webhook: true },
  S
)

/**
 * A monitor's quorum confirmed it Down, or saw it come back Up. For the team
 * only: they fire for monitors that are hidden and for outages that are not
 * posted, so nothing public subscribes to them (no notification key), and they
 * reach a webhook or integration only through an explicit subscription.
 */
export const statusMonitorDown = decl('status.monitor_down', 'status_component', {}, S)
export const statusMonitorUp = decl('status.monitor_up', 'status_component', {}, S)
