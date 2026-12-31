/**
 * Status-page event declarations. All are webhook-exposed. An incident's
 * publish and update, and a monitor's Down and Up, also reach workflows: the
 * status subject's triggers (domains/workflows/status-trigger.ts) map them.
 * The two publish events, and an update posted with "Notify
 * subscribers", also drive the status-subscription notification path (its own
 * resolver), so notification is keyed 'status' for them. Status events carry
 * no board, so webhook board filters do not apply.
 */
import { decl } from './helpers'

const S = 'status_page'

export const statusIncidentCreated = decl(
  'status.incident_created',
  'status_incident',
  { webhook: true, workflow: true, notification: 'status' },
  S
)
export const statusIncidentUpdated = decl(
  'status.incident_updated',
  'status_incident',
  { webhook: true, workflow: true, notification: 'status' },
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
 * A monitor's quorum confirmed it Down, or saw it come back Up, and a checked
 * certificate crossed one of its warning thresholds. For the team: they fire
 * for monitors that are hidden and for outages that are not posted, so no
 * subscriber hears them (no notification key). A webhook or integration gets
 * them only when the team subscribes it. Their payloads are versioned
 * (`version`) and never carry an unposted incident's draft.
 */
export const statusMonitorDown = decl(
  'status.monitor_down',
  'status_component',
  { webhook: true, workflow: true },
  S
)
export const statusMonitorUp = decl(
  'status.monitor_up',
  'status_component',
  { webhook: true, workflow: true },
  S
)
export const statusMonitorCertExpiring = decl(
  'status.monitor_cert_expiring',
  'status_component',
  { webhook: true },
  S
)

/**
 * A monitor's Not posted incident was posted: by a person (Post, or Post as
 * past incident), or unattended by the escalation sweep once the unattended
 * post guard passed. Team only, like the two above. An unattended post over
 * the daily auto-post email cap says so (`emailCapReached`), and the team is
 * told it went out without the email.
 */
export const statusMonitorPosted = decl('status.monitor_posted', 'status_component', {}, S)
export const statusMonitorAutoPosted = decl('status.monitor_auto_posted', 'status_component', {}, S)
/**
 * "Could not verify, not posted": the unattended post guard held a Not posted
 * incident back. Written once per reason, not on every retry.
 */
export const statusMonitorPostBlocked = decl(
  'status.monitor_post_blocked',
  'status_component',
  {},
  S
)
/** Flap damping switched a monitor that kept posting itself to Confirm first. */
export const statusMonitorFlapDamped = decl('status.monitor_flap_damped', 'status_component', {}, S)
