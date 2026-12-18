/**
 * Input/Output types for the Status page domain (Status Product Spec §5-6).
 */
import type {
  StatusComponentId,
  StatusComponentGroupId,
  StatusIncidentId,
  StatusUpdateId,
  StatusSubscriptionId,
  StatusSubscriptionRequestId,
  StatusIncidentSubscriptionId,
  StatusIncidentTemplateId,
  PrincipalId,
  SegmentId,
} from '@quackback/ids'
import type {
  StatusComponentStatus,
  StatusIncidentStatus,
  StatusMaintenanceStatus,
  StatusIncidentKind,
  StatusIncidentImpact,
  StatusComponentEventSource,
  StatusSubscriptionScope,
  StatusSubscriptionSource,
  StatusSubscriptionRequestScope,
  StatusCheckType,
  StatusComponentVisibility,
  StatusPublishMode,
} from '@/lib/server/db'
import type { MonitorCheckInput, MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import type { InboundAlertMapping } from '@/lib/shared/status-inbound-alert'

export type {
  StatusComponentStatus,
  StatusIncidentStatus,
  StatusMaintenanceStatus,
  StatusIncidentKind,
  StatusIncidentImpact,
  StatusComponentEventSource,
  StatusSubscriptionScope,
  StatusSubscriptionSource,
  StatusSubscriptionRequestScope,
}

// ============================================================================
// Component / group input types
// ============================================================================

export interface CreateStatusComponentGroupInput {
  name: string
  collapsed?: boolean
  /** Monitors in the group that go Down together share one incident; on by default. */
  shareIncident?: boolean
}

export interface UpdateStatusComponentGroupInput {
  name?: string
  collapsed?: boolean
  shareIncident?: boolean
}

export interface CreateStatusComponentInput {
  name: string
  description?: string | null
  groupId?: StatusComponentGroupId | null
  status?: StatusComponentStatus
  showUptime?: boolean
  segmentIds?: SegmentId[]
  /** Who set a non-operational initial status, for its history row and
   *  `status.component_changed` event. Defaults to 'manual'. */
  source?: Extract<StatusComponentEventSource, 'manual' | 'api'>
  /** The monitor's type, check and settings. Left out, it is a manual monitor. */
  monitor?: MonitorSettingsInput
}

export interface UpdateStatusComponentInput {
  name?: string
  description?: string | null
  groupId?: StatusComponentGroupId | null
  showUptime?: boolean
  segmentIds?: SegmentId[]
  monitor?: MonitorSettingsInput
  /** Who made the edit, for a status change it causes. Defaults to 'manual'. */
  source?: Extract<StatusComponentEventSource, 'manual' | 'api'>
}

export interface StatusComponentGroupWithComponents {
  id: StatusComponentGroupId
  name: string
  position: number
  collapsed: boolean
  /** Monitors in the group that go Down together share one incident. */
  shareIncident: boolean
  components: StatusComponentRow[]
}

export interface StatusComponentRow {
  id: StatusComponentId
  groupId: StatusComponentGroupId | null
  name: string
  description: string | null
  status: StatusComponentStatus
  position: number
  showUptime: boolean
  segmentIds: string[]
  checkType: StatusCheckType
  visibility: StatusComponentVisibility
  /** The name visitors read; null shows `name`. */
  publicName: string | null
  pausedAt: Date | null
  intervalSeconds: number | null
  publishMode: StatusPublishMode
  downStatus: StatusComponentStatus
  escalationMinutes: number
  slowThresholdMs: number | null
  slowAsDegraded: boolean
  /** Whether the public page charts its response time. */
  showResponseTime: boolean
  checkSources: string[] | null
  downQuorum: number | null
  /** Who gets its Down and Up alerts; null is every teammate who manages the status page. */
  downAlertRecipients: string[] | null
  upAlertRecipients: string[] | null
  /**
   * What the monitor checks, with no secret in it, and the names of its
   * secret headers (never their values). Null for a monitor with no check.
   * For people who manage the status page only.
   */
  checkConfig: (MonitorCheckInput & { secretHeaderNames: string[] }) | null
  /** On switching back from a push monitor, the editor must account for stored HTTP credentials. */
  retainedHttpAuth?: { origin: string | null; secretHeaderNames: string[] }
  /** A Heartbeat monitor's grace period in seconds, the default filled in; null for other types. */
  graceSeconds: number | null
  /** A heartbeat without an override follows changes to its interval. Admin editor only. */
  automaticGrace?: boolean
  /**
   * An Inbound alert monitor's field mapping, and whether a signing secret is
   * stored (never the secret). Null for other types. For people who manage
   * the status page only.
   */
  inboundAlert: (InboundAlertMapping & { hasSigningSecret: boolean }) | null
  /**
   * A Heartbeat monitor's ping URL, present only on the write that issued
   * it (create, a switch to Heartbeat, or rotate). It is never shown again.
   */
  pingUrl?: string
  /**
   * An Inbound alert monitor's webhook URL, present only on the write that
   * issued it (create, a switch to Inbound alert, or rotate).
   */
  webhookUrl?: string
}

// ============================================================================
// Incident / maintenance input types
// ============================================================================

/** One affected component and the status to apply to it while the incident is open. */
export interface StatusIncidentComponentInput {
  componentId: StatusComponentId
  componentStatus: StatusComponentStatus
}

/** Creates the incident directly resolved with historical timestamps; applies
 *  no component changes and is never notified (Status Product Spec §2, §5). */
export interface StatusIncidentBackfillInput {
  startedAt: Date
  resolvedAt: Date
}

export interface CreateStatusIncidentInput {
  kind: StatusIncidentKind
  title: string
  /** Initial lifecycle status (incident: investigating|identified|monitoring|resolved;
   *  maintenance: scheduled|in_progress|verifying|completed). */
  status: StatusIncidentStatus | StatusMaintenanceStatus
  /** Ignored for kind='maintenance' (impact is always 'maintenance'). */
  impact?: StatusIncidentImpact
  /** Pins `impact` instead of auto-deriving it from affected components. */
  impactOverride?: boolean
  affectedComponents: StatusIncidentComponentInput[]
  /** Body of the first status_incident_updates row. */
  body: string
  /** Maintenance window bounds. */
  scheduledStartAt?: Date | null
  scheduledEndAt?: Date | null
  autoStart?: boolean
  autoComplete?: boolean
  backfill?: StatusIncidentBackfillInput
  /** Whether the publish claim actually dispatches the subscriber email. Defaults true. */
  notifySubscribers?: boolean
  /** Provenance: the template the first update was inserted from, if any. */
  templateId?: StatusIncidentTemplateId | null
}

export interface UpdateStatusIncidentInput {
  title?: string
  impact?: StatusIncidentImpact
  impactOverride?: boolean
  affectedComponents?: StatusIncidentComponentInput[]
  scheduledStartAt?: Date | null
  scheduledEndAt?: Date | null
  autoStart?: boolean
  autoComplete?: boolean
}

export interface PostIncidentUpdateInput {
  status: StatusIncidentStatus | StatusMaintenanceStatus
  body: string
  /** When the new status is terminal (resolved/completed), skip restoring
   *  affected components to 'operational' (partial-recovery checkbox). */
  skipRestore?: boolean
  /** Provenance: the template this update was inserted from, if any. */
  templateId?: StatusIncidentTemplateId | null
  /** Email this update to the incident's subscribers. Unset: on for the update
   *  that resolves an incident whose publish was emailed, off otherwise
   *  (`defaultNotifyOnUpdate`). */
  notifySubscribers?: boolean
}

export interface StatusIncidentUpdateRow {
  id: StatusUpdateId
  status: StatusIncidentStatus | StatusMaintenanceStatus
  body: string
  createdBy: PrincipalId | null
  /** When subscribers were emailed this update; null when it was not emailed. */
  notifiedAt: Date | null
  /** How many subscriber emails this update queued; null when it was not
   *  emailed, not yet sent, or sent before the number was recorded. */
  notifiedRecipientCount: number | null
  createdAt: Date
}

export interface StatusIncidentAffectedComponent {
  componentId: StatusComponentId
  componentStatus: StatusComponentStatus
  name: string
  segmentIds: string[]
}

export interface StatusIncidentWithDetails {
  id: StatusIncidentId
  kind: StatusIncidentKind
  title: string
  status: StatusIncidentStatus | StatusMaintenanceStatus
  impact: StatusIncidentImpact
  impactOverride: boolean
  scheduledStartAt: Date | null
  scheduledEndAt: Date | null
  autoStart: boolean
  autoComplete: boolean
  startedAt: Date
  resolvedAt: Date | null
  backfilled: boolean
  notifiedAt: Date | null
  /** The publisher's "Email subscribers" choice; false means never emailed. */
  notifySubscribers: boolean
  /** How many subscriber emails the publish queued; null when it was not
   *  emailed, not yet sent, or sent before the number was recorded. */
  notifiedRecipientCount: number | null
  createdBy: PrincipalId | null
  createdAt: Date
  updatedAt: Date
  affectedComponents: StatusIncidentAffectedComponent[]
  updates: StatusIncidentUpdateRow[]
}

export interface ListStatusIncidentsParams {
  kind?: StatusIncidentKind
  /** 'active' = not resolved/completed; 'resolved' = resolved/completed. */
  state?: 'active' | 'resolved' | 'all'
  /** Only rows in one of these lifecycle statuses, applied before `limit`. */
  statuses?: Array<StatusIncidentStatus | StatusMaintenanceStatus>
  /** 'newest' (default) = most recently created first, and pages by `cursor`;
   *  'soonest' = earliest scheduled start first (none last), one page only. */
  order?: 'newest' | 'soonest'
  /** Case-insensitive title match. */
  search?: string
  cursor?: string
  limit?: number
}

export interface StatusIncidentListResult {
  items: StatusIncidentWithDetails[]
  nextCursor: string | null
  hasMore: boolean
}

// ============================================================================
// Templates
// ============================================================================

export interface CreateStatusIncidentTemplateInput {
  name: string
  title: string
  body: string
  impact?: StatusIncidentImpact
  componentIds?: StatusComponentId[]
}

export interface UpdateStatusIncidentTemplateInput {
  name?: string
  title?: string
  body?: string
  impact?: StatusIncidentImpact
  componentIds?: StatusComponentId[]
}

export interface StatusIncidentTemplateRow {
  id: StatusIncidentTemplateId
  name: string
  title: string
  body: string
  impact: StatusIncidentImpact
  componentIds: StatusComponentId[]
  /** Times this template has been used (count of update rows referencing it). */
  usageCount: number
}

// ============================================================================
// Subscriptions
// ============================================================================

export interface StatusSubscriptionStatus {
  principalId: PrincipalId
  subscribed: boolean
  scope: StatusSubscriptionScope
  componentIds: StatusComponentId[]
  source: StatusSubscriptionSource | null
  unsubscribedAt: Date | null
}

export interface StatusSubscriptionAdminRow {
  id: StatusSubscriptionId
  principalId: PrincipalId
  displayName: string | null
  email: string | null
  scope: StatusSubscriptionScope
  componentIds: StatusComponentId[]
  source: StatusSubscriptionSource
  unsubscribedAt: Date | null
  createdAt: Date
}

export interface StatusSubscriptionListResult {
  items: StatusSubscriptionAdminRow[]
  nextCursor: string | null
  hasMore: boolean
}

export interface StatusSubscriptionCounts {
  total: number
  active: number
  unsubscribed: number
}

export interface StatusSubscriptionCsvImportResult {
  imported: number
  /** Emails that didn't match an existing user account. */
  skipped: number
  /** Matched people who had unsubscribed; left unsubscribed. */
  optedOut: number
  total: number
}

/** Full unpaginated subscriber row for the admin CSV export. */
export interface StatusSubscriptionExportRow {
  displayName: string | null
  email: string | null
  /** `incident`: a follow of one incident, named by `incidentTitle`. */
  scope: StatusSubscriptionScope | 'incident'
  componentCount: number
  incidentTitle: string | null
  source: StatusSubscriptionSource
  createdAt: Date
  unsubscribedAt: Date | null
}

/** One active follow of an open incident, for the admin's Incident followers list. */
export interface StatusIncidentFollowAdminRow {
  id: StatusIncidentSubscriptionId
  principalId: PrincipalId
  incidentId: StatusIncidentId
  incidentTitle: string
  source: StatusSubscriptionSource
  createdAt: Date
  displayName: string | null
  email: string | null
}

/** An email subscription still waiting for its owner to confirm it. */
export interface StatusSubscriptionRequestAdminRow {
  id: StatusSubscriptionRequestId
  email: string
  scope: StatusSubscriptionRequestScope
  componentCount: number
  incidentTitle: string | null
  createdAt: Date
  expiresAt: Date
}

// ============================================================================
// Viewer-facing (public) shapes
// ============================================================================

export interface PublicStatusComponent {
  id: StatusComponentId
  name: string
  description: string | null
  status: StatusComponentStatus
  showUptime: boolean
  /** Whether the page charts its response time (turned on, and a probed check). */
  showResponseTime: boolean
}

export interface PublicStatusComponentGroup {
  id: StatusComponentGroupId
  name: string
  collapsed: boolean
  components: PublicStatusComponent[]
}

export interface PublicStatusIncidentUpdate {
  id: StatusUpdateId
  status: StatusIncidentStatus | StatusMaintenanceStatus
  body: string
  createdAt: Date
}

/** Affected-components list is filtered to what THIS viewer can see — see
 *  Status Product Spec §4 (an incident hidden component must not leak here). */
export interface PublicStatusIncident {
  id: StatusIncidentId
  kind: StatusIncidentKind
  title: string
  status: StatusIncidentStatus | StatusMaintenanceStatus
  impact: StatusIncidentImpact
  scheduledStartAt: Date | null
  scheduledEndAt: Date | null
  /** When it began. A monitor's incident starts when the outage was
   *  detected, which can be before it was posted. */
  startedAt: Date
  resolvedAt: Date | null
  /** When it was posted on the page. */
  postedAt: Date
  /** When the next public update is promised; null when none is. */
  nextUpdateAt: Date | null
  affectedComponents: Array<{
    id: StatusComponentId
    /** The Name on status page. */
    name: string
    componentStatus: StatusComponentStatus
  }>
  updates: PublicStatusIncidentUpdate[]
}

export interface StatusDayGroup {
  /** UTC day, `YYYY-MM-DD`. */
  date: string
  incidents: PublicStatusIncident[]
}

export interface StatusPageTopLevel {
  /** Banner status — worst-of over the viewer's visible components (§2, §5). */
  status: StatusComponentStatus
  /** Same derivation as `status` today; kept as a distinct field for a future
   *  override (e.g. a manually-pinned banner) without an API shape change. */
  worstComponentStatus: StatusComponentStatus
  activeIncidentCount: number
}

export interface StatusPageSnapshot {
  topLevel: StatusPageTopLevel
  groups: PublicStatusComponentGroup[]
  ungroupedComponents: PublicStatusComponent[]
  activeIncidents: PublicStatusIncident[]
  upcomingMaintenance: PublicStatusIncident[]
  /** Resolved incidents that started inside `recentWindow`, grouped by UTC
   *  day, newest first. Only days with an incident appear, so the list is
   *  empty when the window had none. */
  recentIncidents: StatusDayGroup[]
  /** The recent-incidents window. Incident history resumes from its `start`
   *  (`IncidentHistoryParams.before`) so it never repeats these incidents. */
  recentWindow: { start: Date; days: number }
}

export interface UptimeDay {
  /** UTC day, `YYYY-MM-DD`. */
  date: string
  worstStatus: StatusComponentStatus
  /** 0-100, rounded to 2 decimal places; null when nothing was measured that day. */
  uptimePct: number | null
  /** Posted incidents on the service that were open during the day. */
  incidents: number
}

/** Uptime (0-100, 2 decimal places) over the last 24 hours and the last 7,
 *  30 and 90 UTC days; null with nothing measured, or past the window read. */
export interface UptimeRanges {
  h24: number | null
  d7: number | null
  d30: number | null
  d90: number | null
}

export interface UptimeSeries {
  componentId: StatusComponentId
  days: UptimeDay[]
  uptime: UptimeRanges
  /** Milliseconds measured over each range; null past the window read. */
  measuredMs: UptimeRanges
}

export interface IncidentHistoryParams {
  cursor?: string
  limit?: number
  /** Leave out incidents that started at or after this instant: the page's
   *  recent window (`StatusPageSnapshot.recentWindow.start`) already lists them. */
  before?: Date
}

export interface IncidentHistoryResult {
  items: PublicStatusIncident[]
  nextCursor: string | null
  hasMore: boolean
}
