/**
 * Status page domain barrel.
 *
 * Import service functions directly:
 *   - './status.service' for incident/maintenance lifecycle + templates
 *   - './status.components' for component/group CRUD
 *   - './status.recompute' for a service's public status and manual status writes
 *   - './status.maintenance' for scheduled-window automation
 *   - './status.audience' for the Layer-1 page gate
 *   - './status.public' for viewer-scoped reads
 *   - './status.banner' for the messenger's status banner
 *   - './status.subscription' for the subscriber pipeline
 *   - './status.calc' for pure derivations (unit-testable, no DB)
 */
export type {
  StatusComponentStatus,
  StatusIncidentStatus,
  StatusMaintenanceStatus,
  StatusIncidentKind,
  StatusIncidentImpact,
  StatusComponentEventSource,
  StatusSubscriptionScope,
  StatusSubscriptionSource,
  CreateStatusComponentGroupInput,
  UpdateStatusComponentGroupInput,
  CreateStatusComponentInput,
  UpdateStatusComponentInput,
  StatusComponentGroupWithComponents,
  StatusComponentRow,
  StatusIncidentComponentInput,
  StatusIncidentBackfillInput,
  CreateStatusIncidentInput,
  UpdateStatusIncidentInput,
  PostIncidentUpdateInput,
  StatusIncidentUpdateRow,
  StatusIncidentAffectedComponent,
  StatusIncidentWithDetails,
  ListStatusIncidentsParams,
  StatusIncidentListResult,
  CreateStatusIncidentTemplateInput,
  UpdateStatusIncidentTemplateInput,
  StatusIncidentTemplateRow,
  StatusSubscriptionStatus,
  StatusSubscriptionAdminRow,
  StatusSubscriptionListResult,
  StatusSubscriptionCounts,
  StatusSubscriptionCsvImportResult,
  StatusSubscriptionExportRow,
  StatusIncidentFollowAdminRow,
  StatusSubscriptionRequestAdminRow,
  PublicStatusComponent,
  PublicStatusComponentGroup,
  PublicStatusIncidentUpdate,
  PublicStatusIncident,
  StatusDayGroup,
  StatusPageTopLevel,
  StatusPageSnapshot,
  UptimeDay,
  UptimeSeries,
  IncidentHistoryParams,
  IncidentHistoryResult,
} from './status.types'

export {
  deriveTopLevelStatus,
  deriveImpact,
  deriveUptimeDays,
  type UptimeStatusEvent,
} from './status.calc'

export {
  createStatusComponentGroup,
  updateStatusComponentGroup,
  deleteStatusComponentGroup,
  reorderStatusComponentGroups,
  listStatusComponentGroupsWithComponents,
  listUngroupedStatusComponents,
  createStatusComponent,
  updateStatusComponent,
  deleteStatusComponent,
  setStatusMonitorPaused,
  reorderStatusComponents,
  writeStatusEvent,
  type StatusEventType,
} from './status.components'

export { onMonitorConfigChanged, findStatusComponentRow } from './status.monitors'
export { rotateHeartbeatPingUrl } from './status.heartbeat'
export { rotateInboundWebhookUrl } from './status.inbound-alert'
export { importStatusMonitors } from './status.monitor-import'

// A monitor's Not posted incident: Post, Post as past incident, Snooze and
// Not an outage. Unattended posting runs in the escalation sweep; the REST
// API and MCP post through the same guard.
export {
  postDowntime,
  postDowntimeAsPastIncident,
  snoozeDowntime,
  dismissDowntime,
  undoDismissDowntime,
  updateDowntimeDraft,
  type DowntimePostResult,
  type DowntimeActionResult,
  type GuardedPostResult,
  type DowntimeRefusal,
} from './status.monitor-post'
export {
  postDowntimeGuarded,
  postDowntimeAsPastIncidentGuarded,
} from './status.monitor-requested-post'
export { listMonitorDowntimes, type MonitorDowntimeRow } from './status.monitor-downtimes'

// The Overview's monitors and the decisions waiting on the team.
export {
  getOverviewMonitors,
  type OverviewMonitor,
  type OverviewDecision,
  type OverviewMonitorState,
} from './status.overview'

// The one recompute of a service's public status, for every write that
// changes what decides it (Post and auto-resolve included).
export {
  setManualStatus,
  assertStatusSettableByHand,
  recompute,
  recomputeComponents,
  type RecomputeCause,
} from './status.recompute'

export {
  createIncident,
  updateIncident,
  postIncidentUpdate,
  deleteIncident,
  clearStatusHistory,
  getStatusIncidentById,
  findStatusIncidentById,
  listStatusIncidents,
  notifyStatusIncidentPublished,
  reconcileStatusNotifications,
  listStatusIncidentTemplates,
  createStatusIncidentTemplate,
  updateStatusIncidentTemplate,
  deleteStatusIncidentTemplate,
} from './status.service'

export {
  enqueueMaintenanceJobs,
  cancelMaintenanceJobs,
  handleMaintenanceStart,
  handleMaintenanceComplete,
  startMaintenanceNow,
  reconcileMaintenanceWindows,
} from './status.maintenance'

export {
  createMaintenanceWindow,
  updateMaintenanceWindow,
  setMaintenanceWindowPaused,
  deleteMaintenanceWindow,
  getMaintenanceWindow,
  listMaintenanceWindows,
  MAINTENANCE_REPEATS,
  type MaintenanceWindowInput,
  type MaintenanceWindowView,
  type MaintenanceWindowList,
  type MaintenanceWindowState,
  type UnownedMaintenance,
} from './status.maintenance-windows'

export { isStatusAudienceGranted } from './status.audience'

export {
  getStatusPageSnapshot,
  getPublicStatusIncident,
  getUptimeSeries,
  listIncidentHistory,
  listStatusFeedItems,
  statusIncidentLastActivityAt,
  getVisitorTopLevelStatus,
  listActiveStatusIncidents,
} from './status.public'

export { rankStatusBannerItems, type StatusBannerItem } from './status.banner'

export {
  subscribe,
  unsubscribe,
  resubscribe,
  getMySubscription,
  getActiveSubscribersForComponents,
  getActiveSubscriptionsForComponents,
  countActiveSubscribersForComponents,
  addStatusSubscriberByEmail,
  importStatusSubscribersFromEmails,
  removeStatusSubscriberByAdmin,
  countStatusSubscriberSlots,
} from './status.subscription'

export {
  listStatusSubscriptions,
  getStatusSubscriptionCounts,
  listAllStatusSubscribersForExport,
  listOpenIncidentFollows,
} from './status.subscription-admin'

export {
  requestEmailSubscription,
  previewConfirmLink,
  confirmEmailSubscription,
  listPendingSubscriptionRequests,
  countPendingSubscriptionRequests,
  deletePendingSubscriptionRequest,
} from './status.email-subscription'
