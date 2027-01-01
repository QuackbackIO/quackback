/**
 * Status page product (Status Product Spec §5): components + groups, incidents
 * and scheduled maintenance (one discriminated table), the public update
 * timeline, an append-only component status-event log that uptime bars are
 * derived from, principal-based subscriptions, and incident templates.
 *
 * Audience model: the page-level gate lives in StatusSettings (settings
 * metadata bag); per-component narrowing uses `segmentIds` — [] = everyone
 * who can see the page (the changelog-category gate pattern).
 */
import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
  index,
  uniqueIndex,
  jsonb,
  primaryKey,
  foreignKey,
  bigint,
  date,
} from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumn, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { principal } from './auth'
import { conversations } from './conversation'

/** Component status values (industry-standard 5-state model). */
export type StatusComponentStatus =
  'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage' | 'under_maintenance'

/** Incident lifecycle. Maintenance rows use the maintenance lifecycle instead. */
export type StatusIncidentStatus = 'investigating' | 'identified' | 'monitoring' | 'resolved'
export type StatusMaintenanceStatus = 'scheduled' | 'in_progress' | 'verifying' | 'completed'

export type StatusIncidentKind = 'incident' | 'maintenance'
export type StatusIncidentImpact = 'none' | 'minor' | 'major' | 'critical' | 'maintenance'

/**
 * How a component status event was produced. 'monitor': a checked monitor's
 * posted Down, or its recovery, moved what the check publishes.
 */
export type StatusComponentEventSource = 'incident' | 'maintenance' | 'manual' | 'api' | 'monitor'

/**
 * What a monitor checks. 'manual' has no check: a person sets its status.
 * Stored as text with no CHECK, so a new type or a rollback needs no DDL.
 */
export type StatusCheckType =
  'manual' | 'http' | 'keyword' | 'heartbeat' | 'port' | 'dns' | 'inbound'
/** What a confirmed Down does: hold the incident for a person, or post it. */
export type StatusPublishMode = 'confirm_first' | 'post_automatically'
/** Who sees a component on the public page. */
export type StatusComponentVisibility = 'everyone' | 'segments' | 'hidden'
/** A monitor's state: the quorum over its sources. */
export type StatusMonitorState = 'up' | 'down' | 'unknown' | 'pending'
/** One source's verdict on one monitor. */
export type StatusSourceVerdict = 'up' | 'down' | 'unknown'
export type StatusDowntimeState = 'not_posted' | 'posted' | 'dismissed'
/**
 * Why a downtime ended: the monitor came back Up, its check was edited, or it
 * was paused or deleted.
 */
export type StatusDowntimeEndReason = 'recovered' | 'check_changed' | 'paused' | 'deleted'
/**
 * Why the unattended post guard held a Not posted incident back:
 * - `paused`, `deleted`, `not_monitored`: the monitor is paused, deleted or
 *   no longer checked;
 * - `config_changed`: what it checks changed since the Down was confirmed;
 * - `hidden`: a hidden monitor has nobody to tell;
 * - `maintenance`: maintenance on the monitor is running;
 * - `never_up`: the First Up guard (not Up once since it was set up or its
 *   check changed);
 * - `source_unavailable`: a confirming source's lease lapsed or its breaker
 *   is open;
 * - `check_passed`, `not_checked`: the fresh check passed, or could not run;
 * - `not_verifiable`: no fresh check exists for this check type;
 * - `alert_stale`: an inbound alert monitor's last Down alert is older than
 *   its staleness window, so the sender may no longer be alerting.
 */
export type StatusPostBlockedReason =
  | 'paused'
  | 'deleted'
  | 'not_monitored'
  | 'config_changed'
  | 'hidden'
  | 'maintenance'
  | 'never_up'
  | 'source_unavailable'
  | 'check_passed'
  | 'not_checked'
  | 'not_verifiable'
  | 'alert_stale'
export type StatusRollupGranularity = 'hour' | 'day'
/** 'probe' checks targets on a schedule; 'push' receives pings or alerts. */
export type StatusMonitorSourceKind = 'probe' | 'push'
/** Who opened an incident: a person, or a monitor going Down. */
export type StatusIncidentSource = 'manual' | 'monitor'

/**
 * The stored request and response of a failed check: method, URL with
 * userinfo removed and the query string redacted, status line, allowlisted
 * response headers, and a body excerpt of at most 1 KiB. Request headers are
 * never stored.
 */
export interface StatusCheckSample {
  method: string
  url: string
  statusLine?: string | null
  headers?: Record<string, string>
  bodyExcerpt?: string | null
}

/**
 * How a maintenance window repeats: never, every day, every week on its
 * chosen weekdays, or every month on its start date's day.
 */
export type StatusMaintenanceRepeat = 'none' | 'daily' | 'weekly' | 'monthly'

export type StatusSubscriptionScope = 'page' | 'components'
/** `email`: a visitor without an account subscribed and confirmed by email. */
export type StatusSubscriptionSource = 'self_serve' | 'auto' | 'admin' | 'csv_import' | 'email'
/** What an email subscription asks for: the page, chosen services, or one incident. */
export type StatusSubscriptionRequestScope = StatusSubscriptionScope | 'incident'

export const statusComponentGroups = pgTable('status_component_groups', {
  id: typeIdWithDefault('status_group')('id').primaryKey(),
  name: text('name').notNull(),
  position: integer('position').default(0).notNull(),
  // Render the group collapsed by default on the public page.
  collapsed: boolean('collapsed').default(false).notNull(),
  // Monitors in the group that go Down together share one incident.
  shareIncident: boolean('share_incident').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const statusComponents = pgTable(
  'status_components',
  {
    id: typeIdWithDefault('status_component')('id').primaryKey(),
    groupId: typeIdColumnNullable('status_group')('group_id').references(
      () => statusComponentGroups.id,
      { onDelete: 'set null' }
    ),
    name: text('name').notNull(),
    description: text('description'),
    status: text('status').$type<StatusComponentStatus>().default('operational').notNull(),
    position: integer('position').default(0).notNull(),
    showUptime: boolean('show_uptime').default(true).notNull(),
    // Whether the public page charts its response time; off until turned on.
    showResponseTime: boolean('show_response_time').default(false).notNull(),
    // Segments this component is visible to; [] = everyone who can see the page.
    segmentIds: jsonb('segment_ids').$type<string[]>().notNull().default([]),
    // Soft delete keeps incident history readable.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    // ---- Monitoring. A component is a monitor; 'manual' monitors have no check.
    checkType: text('check_type').$type<StatusCheckType>().default('manual').notNull(),
    // URL, method, keyword, expected codes, certificate check. Never secrets.
    checkConfig: jsonb('check_config').$type<Record<string, unknown>>(),
    // Request secrets (headers, credentials), encrypted at rest; never
    // plaintext and never returned to a reader.
    checkSecretsEnc: text('check_secrets_enc'),
    intervalSeconds: integer('interval_seconds'),
    publishMode: text('publish_mode').$type<StatusPublishMode>().default('confirm_first').notNull(),
    // The public status a confirmed Down shows as.
    downStatus: text('down_status')
      .$type<StatusComponentStatus>()
      .default('major_outage')
      .notNull(),
    slowThresholdMs: integer('slow_threshold_ms'),
    slowAsDegraded: boolean('slow_as_degraded').default(false).notNull(),
    // The name visitors read; null shows `name`.
    publicName: text('public_name'),
    // Who sees the component. 'segments' narrows it to `segmentIds`.
    visibility: text('visibility').$type<StatusComponentVisibility>().default('everyone').notNull(),
    // The status a person set on a manual monitor; null reads operational.
    manualStatus: text('manual_status').$type<StatusComponentStatus>(),
    // The monitor state the public status last reflected.
    publishedCheckState: text('published_check_state').$type<StatusMonitorState>(),
    escalationMinutes: integer('escalation_minutes').default(10).notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    // Source ids the monitor is checked from; null = every enabled source.
    checkSources: jsonb('check_sources').$type<string[]>(),
    // Down when this many sources say Down; null = a majority of them.
    downQuorum: integer('down_quorum'),
    // Bumped whenever what the monitor checks changes.
    configRevision: integer('config_revision').default(0).notNull(),
    // First Up since the monitor was created or its check last changed.
    firstUpAt: timestamp('first_up_at', { withTimezone: true }),
    // Who gets its Down and Up alerts: principal ids, or null for every
    // teammate who manages the status page. [] turns that alert off.
    downAlertRecipients: jsonb('down_alert_recipients').$type<string[]>(),
    upAlertRecipients: jsonb('up_alert_recipients').$type<string[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('status_components_group_idx').on(table.groupId),
    index('status_components_deleted_at_idx').on(table.deletedAt),
  ]
)

/**
 * Append-only status history; a manual service's uptime bar is a step function
 * over this log and the past incidents logged on it.
 */
export const statusComponentEvents = pgTable(
  'status_component_events',
  {
    id: typeIdWithDefault('status_update')('id').primaryKey(),
    componentId: typeIdColumn('status_component')('component_id')
      .notNull()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    status: text('status').$type<StatusComponentStatus>().notNull(),
    source: text('source').$type<StatusComponentEventSource>().notNull(),
    // Legacy replicas omit this flag. See migration 0366.
    recomputed: boolean('recomputed').default(false).notNull(),
    incidentId: typeIdColumnNullable('status_incident')('incident_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('status_component_events_component_idx').on(table.componentId, table.createdAt)]
)

export const statusIncidents = pgTable(
  'status_incidents',
  {
    id: typeIdWithDefault('status_incident')('id').primaryKey(),
    kind: text('kind').$type<StatusIncidentKind>().notNull(),
    title: text('title').notNull(),
    // Incident lifecycle or maintenance lifecycle depending on `kind`.
    status: text('status').$type<StatusIncidentStatus | StatusMaintenanceStatus>().notNull(),
    impact: text('impact').$type<StatusIncidentImpact>().default('none').notNull(),
    // True when an admin pinned impact manually (stops auto-derivation).
    impactOverride: boolean('impact_override').default(false).notNull(),
    // Maintenance window bounds + automation switches.
    scheduledStartAt: timestamp('scheduled_start_at', { withTimezone: true }),
    scheduledEndAt: timestamp('scheduled_end_at', { withTimezone: true }),
    autoStart: boolean('auto_start').default(true).notNull(),
    autoComplete: boolean('auto_complete').default(true).notNull(),
    // Backfilled incidents set this in the past and never notify.
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    backfilled: boolean('backfilled').default(false).notNull(),
    // Publish-email claim column (changelog notify pattern); null until the
    // email is sent, or stamped at publish when notify_subscribers is false.
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // The publisher's "Email subscribers" choice. False means the publish
    // email is never sent. Such a row is stamped notified_at all the same, so
    // an older version's sweep (which doesn't read this column) never sends
    // it; this column, not notified_at, says whether it was emailed.
    notifySubscribers: boolean('notify_subscribers').default(true).notNull(),
    // How many subscriber emails the publish queued, written by the event
    // dispatcher with the queued emails. Null when not (yet) emailed, and on
    // rows published before it was recorded.
    notifiedRecipientCount: integer('notified_recipient_count'),
    // When the title, scheduled window or affected services last changed
    // through an edit that posts no update; null until such an edit. The
    // status feed announces an edit made after the latest update.
    detailsEditedAt: timestamp('details_edited_at', { withTimezone: true }),
    // Who opened the incident: a person, or a monitor going Down.
    source: text('source').$type<StatusIncidentSource>().default('manual').notNull(),
    // Resolve the incident when its monitors recover.
    autoResolve: boolean('auto_resolve').default(false).notNull(),
    // When the next public update is promised; set only from the composer.
    nextUpdateAt: timestamp('next_update_at', { withTimezone: true }),
    // The reply planned for the conversations linked to it, sent when it
    // resolves, and the teammate it is sent as.
    conversationReply: text('conversation_reply'),
    conversationReplyBy: typeIdColumnNullable('principal')('conversation_reply_by').references(
      () => principal.id,
      { onDelete: 'set null' }
    ),
    createdBy: typeIdColumnNullable('principal')('created_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('status_incidents_kind_status_idx').on(table.kind, table.status),
    index('status_incidents_started_at_idx').on(table.startedAt),
    index('status_incidents_deleted_at_idx').on(table.deletedAt),
  ]
)

/** The public timeline: one row per posted update (the first is the publish body). */
export const statusIncidentTemplates = pgTable('status_incident_templates', {
  id: typeIdWithDefault('status_tmpl')('id').primaryKey(),
  name: text('name').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  impact: text('impact').$type<StatusIncidentImpact>().default('minor').notNull(),
  componentIds: jsonb('component_ids').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const statusIncidentUpdates = pgTable(
  'status_incident_updates',
  {
    id: typeIdWithDefault('status_update')('id').primaryKey(),
    incidentId: typeIdColumn('status_incident')('incident_id')
      .notNull()
      .references(() => statusIncidents.id, { onDelete: 'cascade' }),
    // Lifecycle status at the time of this update.
    status: text('status').$type<StatusIncidentStatus | StatusMaintenanceStatus>().notNull(),
    body: text('body').notNull(),
    createdBy: typeIdColumnNullable('principal')('created_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    // Provenance: the template this update was inserted from, if any. Nulled on
    // template delete so the row survives; usage counts derive from count(*).
    templateId: typeIdColumnNullable('status_tmpl')('template_id'),
    // When subscribers were emailed this update; null when it was not emailed.
    // Stamped on the transaction that posts the update and writes its event.
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // How many subscriber emails this update queued, written by the event
    // dispatcher with the queued emails. Null when not (yet) emailed, and on
    // rows posted before it was recorded.
    notifiedRecipientCount: integer('notified_recipient_count'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('status_incident_updates_incident_idx').on(table.incidentId, table.createdAt),
    // Named to match migration 0201's pg-truncated (63-char) constraint name;
    // drizzle's generated name would be the untruncated 64-char form.
    foreignKey({
      name: 'status_incident_updates_template_id_status_incident_templates_i',
      columns: [table.templateId],
      foreignColumns: [statusIncidentTemplates.id],
    }).onDelete('set null'),
  ]
)

/** M:N incident <-> component, plus the status applied to each while open. */
export const statusIncidentComponents = pgTable(
  'status_incident_components',
  {
    incidentId: typeIdColumn('status_incident')('incident_id')
      .notNull()
      .references(() => statusIncidents.id, { onDelete: 'cascade' }),
    componentId: typeIdColumn('status_component')('component_id')
      .notNull()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    componentStatus: text('component_status').$type<StatusComponentStatus>().notNull(),
  },
  (table) => [
    // Explicit name + alphabetical column order match migration 0179 (drizzle-kit
    // introspects composite PK columns alphabetically).
    primaryKey({
      name: 'status_incident_components_incident_id_component_id_pk',
      columns: [table.componentId, table.incidentId],
    }),
    index('status_incident_components_component_idx').on(table.componentId),
  ]
)

export const statusSubscriptions = pgTable(
  'status_subscriptions',
  {
    id: typeIdWithDefault('status_sub')('id').primaryKey(),
    principalId: typeIdColumn('principal')('principal_id')
      .notNull()
      .references(() => principal.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<StatusSubscriptionScope>().default('page').notNull(),
    // Component IDs when scope = 'components'; [] with scope 'page' = whole page.
    componentIds: jsonb('component_ids').$type<string[]>().notNull().default([]),
    source: text('source').$type<StatusSubscriptionSource>().notNull(),
    // Soft opt-out so the audit trail survives an unsubscribe.
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('status_subscriptions_principal_idx').on(table.principalId)]
)

/**
 * Someone following one incident's updates only, from "Get updates for this
 * incident". Unique per person and incident. A follow keeps its row once the
 * incident ends; it takes a subscriber slot only while the incident is open.
 */
export const statusIncidentSubscriptions = pgTable(
  'status_incident_subscriptions',
  {
    id: typeIdWithDefault('status_inc_sub')('id').primaryKey(),
    principalId: typeIdColumn('principal')('principal_id')
      .notNull()
      .references(() => principal.id, { onDelete: 'cascade' }),
    incidentId: typeIdColumn('status_incident')('incident_id').notNull(),
    source: text('source').$type<StatusSubscriptionSource>().notNull(),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Named here: the generated name runs past Postgres's 63-character limit.
    foreignKey({
      name: 'status_incident_subscriptions_incident_fk',
      columns: [table.incidentId],
      foreignColumns: [statusIncidents.id],
    }).onDelete('cascade'),
    uniqueIndex('status_incident_subscriptions_principal_incident_idx').on(
      table.principalId,
      table.incidentId
    ),
    index('status_incident_subscriptions_incident_idx').on(table.incidentId),
  ]
)

/**
 * An email subscription waiting for its owner to confirm it (double opt-in).
 * Nothing is subscribed, and no person is created, until the emailed link is
 * confirmed. Only the SHA-256 of the link's token is stored.
 */
export const statusSubscriptionRequests = pgTable(
  'status_subscription_requests',
  {
    id: typeIdWithDefault('status_sub_req')('id').primaryKey(),
    // Lowercased and trimmed.
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    scope: text('scope').$type<StatusSubscriptionRequestScope>().notNull(),
    componentIds: jsonb('component_ids').$type<string[]>().notNull().default([]),
    incidentId: typeIdColumnNullable('status_incident')('incident_id').references(
      () => statusIncidents.id,
      { onDelete: 'cascade' }
    ),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('status_subscription_requests_token_hash_idx').on(table.tokenHash),
    index('status_subscription_requests_email_idx').on(table.email),
    index('status_subscription_requests_expires_idx').on(table.expiresAt),
  ]
)

// ============================================================================
// Monitoring
// ============================================================================

/**
 * Where checks come from. A probe source is a pool of probers in one place; a
 * push source receives pings or alerts. Seeded with one probe source,
 * 'builtin', and the push sources 'heartbeat' and 'inbound'. Pooled deployments keep the
 * probe sources in the registry database; this table serves a
 * single-database deployment.
 */
export const statusMonitorSources = pgTable('status_monitor_sources', {
  id: text('id').primaryKey(),
  kind: text('kind').$type<StatusMonitorSourceKind>().notNull(),
  // What the admin calls this location; set by the operator.
  label: text('label'),
  region: text('region'),
  enabled: boolean('enabled').default(true).notNull(),
  shardCount: integer('shard_count').default(1).notNull(),
  // While in the future, the source confirms no new Down.
  breakerOpenUntil: timestamp('breaker_open_until', { withTimezone: true }),
  // SHA-256 (hex) of the key a prober in another place sends to the HTTP
  // interface for this source; null refuses every such request.
  keyHash: text('key_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/**
 * Shard ownership for a single-database deployment: one row per source and
 * shard, claimed with a lease. `epoch` grows with every claim.
 */
export const statusMonitorLeases = pgTable(
  'status_monitor_leases',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => statusMonitorSources.id, { onDelete: 'cascade' }),
    shard: integer('shard').notNull(),
    owner: text('owner'),
    leaseToken: text('lease_token'),
    epoch: bigint('epoch', { mode: 'number' }).default(0).notNull(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (table) => [
    // (source_id, shard) in the migration. drizzle-kit introspects composite
    // keys alphabetically, so the columns are listed that way here.
    primaryKey({ name: 'status_monitor_leases_pkey', columns: [table.shard, table.sourceId] }),
  ]
)

/**
 * The fence for each source in this workspace: the owner stamps its epoch when
 * it claims the source, and every verdict and flush transaction compares it,
 * so a stale owner writes nothing. `flushed_through` is the end of the last
 * rollup bucket flushed, so a retried flush never counts twice.
 */
export const statusMonitorProberClaims = pgTable('status_monitor_prober_claims', {
  sourceId: text('source_id').primaryKey(),
  proberEpoch: bigint('prober_epoch', { mode: 'number' }).default(0).notNull(),
  flushedThrough: timestamp('flushed_through', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/**
 * One row per process role that accepts heartbeat pings, stamped while it
 * accepts them. A heartbeat confirms no Down unless ingest was alive across
 * the whole window: `alive_since` is when the current unbroken run of stamps
 * began.
 */
export const statusIngestLiveness = pgTable('status_ingest_liveness', {
  role: text('role').primaryKey(),
  aliveAt: timestamp('alive_at', { withTimezone: true }).notNull(),
  aliveSince: timestamp('alive_since', { withTimezone: true }),
})

/**
 * A monitor's state (1:1 with a checked component): the quorum over its
 * sources. The prober and heartbeat ingest write here, never to the
 * component row.
 */
export const statusMonitorState = pgTable(
  'status_monitor_state',
  {
    componentId: typeIdColumn('status_component')('component_id')
      .primaryKey()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    state: text('state').$type<StatusMonitorState>().default('pending').notNull(),
    stateChangedAt: timestamp('state_changed_at', { withTimezone: true }),
    // When the quorum was last reached.
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    // The quorum used: Down when `quorum_required` of `quorum_total` say so.
    quorumRequired: integer('quorum_required'),
    quorumTotal: integer('quorum_total'),
    quorumSourceIds: jsonb('quorum_source_ids').$type<string[]>().notNull().default([]),
    lastPingAt: timestamp('last_ping_at', { withTimezone: true }),
    // SHA-256 of the monitor's push token (a Heartbeat's ping URL or an
    // Inbound alert's webhook URL); the token itself is never stored.
    heartbeatTokenHash: text('heartbeat_token_hash'),
    // An Inbound alert monitor's last accepted alert: when, what it said and
    // the alert id it carried. A repeat of the same id and verdict only moves
    // `last_alert_at`.
    lastAlertAt: timestamp('last_alert_at', { withTimezone: true }),
    lastAlertVerdict: text('last_alert_verdict').$type<'down' | 'up'>(),
    lastAlertId: text('last_alert_id'),
    // The certificate last warned about (its expiry) and the threshold in days
    // it was warned at: each threshold is told once per certificate.
    certExpiresAt: timestamp('cert_expires_at', { withTimezone: true }),
    certWarnedDays: integer('cert_warned_days'),
    // When maintenance held back a Down the quorum confirmed; null otherwise.
    // Cleared when the quorum says Up or the Down opens once the hold lifts.
    maintenanceHeldAt: timestamp('maintenance_held_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('status_monitor_state_heartbeat_token_hash_idx').on(table.heartbeatTokenHash),
  ]
)

/**
 * One source's verdict on one monitor. Verdict columns change only when the
 * verdict flips; `last_*` columns are written by the periodic flush.
 */
export const statusMonitorSourceState = pgTable(
  'status_monitor_source_state',
  {
    componentId: typeIdColumn('status_component')('component_id').notNull(),
    sourceId: text('source_id').notNull(),
    verdict: text('verdict').$type<StatusSourceVerdict>().default('unknown').notNull(),
    verdictChangedAt: timestamp('verdict_changed_at', { withTimezone: true }),
    // First failed check of the current failing run.
    firstFailedAt: timestamp('first_failed_at', { withTimezone: true }),
    consecutiveFailures: integer('consecutive_failures').default(0).notNull(),
    consecutivePasses: integer('consecutive_passes').default(0).notNull(),
    lastLatencyMs: integer('last_latency_ms'),
    lastError: text('last_error'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    // The unattended post guard's fresh check, asked of this source's prober
    // (`prober-fresh-check.ts`): the request and the config revision it is
    // for, then the answer and its outcome.
    freshCheckRequestedAt: timestamp('fresh_check_requested_at', { withTimezone: true }),
    freshCheckRevision: integer('fresh_check_revision'),
    freshCheckAnsweredAt: timestamp('fresh_check_answered_at', { withTimezone: true }),
    freshCheckOutcome: text('fresh_check_outcome').$type<'up' | 'down' | 'not_checked'>(),
  },
  (table) => [
    primaryKey({
      name: 'status_monitor_source_state_pkey',
      columns: [table.componentId, table.sourceId],
    }),
    // Named explicitly: drizzle's generated name is over Postgres's 63 characters.
    foreignKey({
      name: 'status_monitor_source_state_component_id_fk',
      columns: [table.componentId],
      foreignColumns: [statusComponents.id],
    }).onDelete('cascade'),
  ]
)

/**
 * The shared Not posted incident of a group's monitors that went Down
 * together. The first Down in a group opens it; later Downs attach to it
 * while it is live. It holds what is decided for all of them: when it posts,
 * a Snooze, the draft words, why the guard held it back, and the incident
 * once posted. Its downtimes carry their own outcome (`state`,
 * `incident_id`) and no `post_at`, so nothing posts one of them alone.
 * At most one is open (no `closed_at`) per group.
 */
export const statusGroupDrafts = pgTable(
  'status_group_drafts',
  {
    id: typeIdWithDefault('status_group_draft')('id').primaryKey(),
    groupId: typeIdColumnNullable('status_group')('group_id').references(
      () => statusComponentGroups.id,
      { onDelete: 'set null' }
    ),
    // When it posts with no person.
    postAt: timestamp('post_at', { withTimezone: true }),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
    snoozedBy: typeIdColumnNullable('principal')('snoozed_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    // Null until a person edits them, so the default words follow the monitors attached.
    draftTitle: text('draft_title'),
    draftBody: text('draft_body'),
    postBlockedReason: text('post_blocked_reason').$type<StatusPostBlockedReason>(),
    // The minimum hold a person's action gave it; no post asked for with no
    // person comes before it.
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    // The resolved incident a Post reopens instead of opening another.
    reopenIncidentId: typeIdColumnNullable('status_incident')('reopen_incident_id'),
    // The incident it posted; null until Post.
    incidentId: typeIdColumnNullable('status_incident')('incident_id').references(
      () => statusIncidents.id,
      { onDelete: 'set null' }
    ),
    // No longer the group's live draft; a new Down in the group opens another.
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('status_group_drafts_open_idx')
      .on(table.groupId)
      .where(sql`${table.closedAt} IS NULL`),
    index('status_group_drafts_post_at_idx')
      .on(table.postAt)
      .where(sql`${table.closedAt} IS NULL`),
    foreignKey({
      name: 'status_group_drafts_reopen_incident_id_fk',
      columns: [table.reopenIncidentId],
      foreignColumns: [statusIncidents.id],
    }).onDelete('set null'),
  ]
)

/**
 * A confirmed Down: an incident that is not posted yet, posted, or dismissed.
 * At most one is open (no `ended_at`) per monitor.
 */
export const statusMonitorDowntimes = pgTable(
  'status_monitor_downtimes',
  {
    id: typeIdWithDefault('status_downtime')('id').primaryKey(),
    componentId: typeIdColumn('status_component')('component_id')
      .notNull()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    // First failed check among the sources that made the quorum.
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    // Why it ended; null while open.
    endReason: text('end_reason').$type<StatusDowntimeEndReason>(),
    rootCause: text('root_cause'),
    sample: jsonb('sample').$type<StatusCheckSample>(),
    state: text('state').$type<StatusDowntimeState>().default('not_posted').notNull(),
    // When an unattended Not posted incident posts.
    postAt: timestamp('post_at', { withTimezone: true }),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true }),
    snoozedBy: typeIdColumnNullable('principal')('snoozed_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    dismissedBy: typeIdColumnNullable('principal')('dismissed_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    draftTitle: text('draft_title'),
    draftBody: text('draft_body'),
    // The component's config_revision when the Down was confirmed.
    configRevision: integer('config_revision').default(0).notNull(),
    confirmingSources: jsonb('confirming_sources').$type<string[]>().notNull().default([]),
    // The posted incident; null until Post.
    incidentId: typeIdColumnNullable('status_incident')('incident_id').references(
      () => statusIncidents.id,
      { onDelete: 'set null' }
    ),
    // When it was posted, and by whom; null `posted_by` on a posted row is
    // an unattended post (the escalation sweep, with no person).
    postedAt: timestamp('posted_at', { withTimezone: true }),
    postedBy: typeIdColumnNullable('principal')('posted_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    // An unattended post that emailed subscribers; counted against the
    // workspace's daily auto-post email cap.
    autoEmailed: boolean('auto_emailed').default(false).notNull(),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    // The incident an automatic resolve closed minutes before this Down; Post
    // reopens it instead of opening another.
    reopenIncidentId: typeIdColumnNullable('status_incident')('reopen_incident_id'),
    // Why the unattended post guard last held it back; null when it has not.
    postBlockedReason: text('post_blocked_reason').$type<StatusPostBlockedReason>(),
    // The minimum hold a person's action gave it (a dismissal undone, the
    // monitor shown); no post asked for with no person comes before it.
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    // The reply planned for the conversations linked before Post; Post
    // copies it to the incident.
    conversationReply: text('conversation_reply'),
    conversationReplyBy: typeIdColumnNullable('principal')('conversation_reply_by').references(
      () => principal.id,
      { onDelete: 'set null' }
    ),
    // The group draft it is attached to; its decisions live there.
    groupDraftId: typeIdColumnNullable('status_group_draft')('group_draft_id'),
    // The group the monitor was in when this downtime opened; a Down after
    // the monitor moved to another group does not resume it.
    groupId: typeIdColumnNullable('status_group')('group_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('status_monitor_downtimes_open_idx')
      .on(table.componentId)
      .where(sql`${table.endedAt} IS NULL`),
    index('status_monitor_downtimes_component_started_idx').on(
      table.componentId,
      table.startedAt.desc().nullsFirst()
    ),
    // Named explicitly: drizzle's generated name is over Postgres's 63 characters.
    foreignKey({
      name: 'status_monitor_downtimes_reopen_incident_id_fk',
      columns: [table.reopenIncidentId],
      foreignColumns: [statusIncidents.id],
    }).onDelete('set null'),
    index('status_monitor_downtimes_post_at_idx')
      .on(table.postAt)
      .where(sql`${table.state} = 'not_posted' AND ${table.endedAt} IS NULL`),
    // Named explicitly: drizzle's generated name is over Postgres's 63 characters.
    foreignKey({
      name: 'status_monitor_downtimes_group_draft_id_fk',
      columns: [table.groupDraftId],
      foreignColumns: [statusGroupDrafts.id],
    }).onDelete('set null'),
    index('status_monitor_downtimes_group_draft_idx')
      .on(table.groupDraftId)
      .where(sql`${table.groupDraftId} IS NOT NULL`),
    // Named explicitly: drizzle's generated name is over Postgres's 63 characters.
    foreignKey({
      name: 'status_monitor_downtimes_group_id_fk',
      columns: [table.groupId],
      foreignColumns: [statusComponentGroups.id],
    }).onDelete('set null'),
    index('status_monitor_downtimes_group_idx')
      .on(table.groupId)
      .where(sql`${table.groupId} IS NOT NULL`),
    index('status_monitor_downtimes_auto_posted_idx')
      .on(table.postedAt)
      .where(sql`${table.postedAt} IS NOT NULL AND ${table.postedBy} IS NULL`),
  ]
)

/**
 * Check counts and latency per monitor, source and bucket, merged additively.
 * `latency_buckets` is a fixed latency histogram, so hours merge into days
 * exactly and percentiles are read from it. Uptime is not stored here: it
 * comes from monitor state transitions.
 */
/**
 * Where a linked conversation's planned reply stands: waiting for the
 * incident to resolve, claimed by a send, sent, failed, or skipped (the
 * conversation was closed by then).
 */
export type StatusLinkReplyState = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped'

/**
 * A support conversation linked to an incident from the inbox. Before Post
 * it points at the Not posted incident (`downtime_id`); Post fills in
 * `incident_id`. One row per conversation and incident; the reply state is
 * per row, so the bulk reply on resolve sends at most once to each.
 */
export const statusIncidentConversations = pgTable(
  'status_incident_conversations',
  {
    id: typeIdWithDefault('status_link')('id').primaryKey(),
    conversationId: typeIdColumn('conversation')('conversation_id').notNull(),
    incidentId: typeIdColumnNullable('status_incident')('incident_id'),
    downtimeId: typeIdColumnNullable('status_downtime')('downtime_id'),
    linkedBy: typeIdColumnNullable('principal')('linked_by'),
    replyState: text('reply_state').$type<StatusLinkReplyState>().default('pending').notNull(),
    // When a send claimed it; a claim older than the lease is taken over.
    replyClaimedAt: timestamp('reply_claimed_at', { withTimezone: true }),
    replyMessageId: typeIdColumnNullable('conversation_msg')('reply_message_id'),
    repliedAt: timestamp('replied_at', { withTimezone: true }),
    replyError: text('reply_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Named explicitly: drizzle's generated names are over Postgres's 63 characters.
    foreignKey({
      name: 'status_incident_conversations_conversation_id_fk',
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'status_incident_conversations_incident_id_fk',
      columns: [table.incidentId],
      foreignColumns: [statusIncidents.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'status_incident_conversations_downtime_id_fk',
      columns: [table.downtimeId],
      foreignColumns: [statusMonitorDowntimes.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'status_incident_conversations_linked_by_fk',
      columns: [table.linkedBy],
      foreignColumns: [principal.id],
    }).onDelete('set null'),
    uniqueIndex('status_incident_conversations_incident_idx')
      .on(table.incidentId, table.conversationId)
      .where(sql`${table.incidentId} IS NOT NULL`),
    uniqueIndex('status_incident_conversations_downtime_idx')
      .on(table.downtimeId, table.conversationId)
      .where(sql`${table.downtimeId} IS NOT NULL`),
    index('status_incident_conversations_conversation_idx').on(table.conversationId),
    index('status_incident_conversations_linked_by_idx')
      .on(table.linkedBy)
      .where(sql`${table.linkedBy} IS NOT NULL`),
  ]
)

export const statusMonitorRollups = pgTable(
  'status_monitor_rollups',
  {
    componentId: typeIdColumn('status_component')('component_id')
      .notNull()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    sourceId: text('source_id').notNull(),
    granularity: text('granularity').$type<StatusRollupGranularity>().notNull(),
    bucketStart: timestamp('bucket_start', { withTimezone: true }).notNull(),
    checks: integer('checks').default(0).notNull(),
    failures: integer('failures').default(0).notNull(),
    latencyCount: integer('latency_count').default(0).notNull(),
    latencySumMs: bigint('latency_sum_ms', { mode: 'number' }).default(0).notNull(),
    latencyMaxMs: integer('latency_max_ms').default(0).notNull(),
    latencyBuckets: integer('latency_buckets').array().notNull().default([]),
  },
  (table) => [
    // (component_id, source_id, granularity, bucket_start) in the migration;
    // alphabetical here, as for leases.
    primaryKey({
      name: 'status_monitor_rollups_pkey',
      columns: [table.bucketStart, table.componentId, table.granularity, table.sourceId],
    }),
    // Retention reads the oldest row of each granularity.
    index('status_monitor_rollups_granularity_bucket_idx').on(table.granularity, table.bucketStart),
  ]
)

/** Recent failed checks per monitor, each from one source. */
export const statusMonitorFailures = pgTable(
  'status_monitor_failures',
  {
    id: typeIdWithDefault('status_failure')('id').primaryKey(),
    componentId: typeIdColumn('status_component')('component_id')
      .notNull()
      .references(() => statusComponents.id, { onDelete: 'cascade' }),
    sourceId: text('source_id').notNull(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
    rootCause: text('root_cause'),
    statusCode: integer('status_code'),
    latencyMs: integer('latency_ms'),
    sample: jsonb('sample').$type<StatusCheckSample>(),
  },
  (table) => [
    index('status_monitor_failures_component_checked_idx').on(
      table.componentId,
      table.checkedAt.desc().nullsFirst()
    ),
  ]
)

/**
 * A maintenance window: a schedule in the window's own timezone, an optional
 * repeat, and the monitors it holds. While an occurrence runs, checks on its
 * monitors confirm no Down and send no alert. Only a window posted on the
 * status page has an incident row (kind 'maintenance'), one per occurrence;
 * a silent window never reaches a public reader.
 */
export const statusMaintenanceWindows = pgTable(
  'status_maintenance_windows',
  {
    id: typeIdWithDefault('status_window')('id').primaryKey(),
    title: text('title').notNull(),
    // The first update visitors read on a posted window.
    message: text('message').default('').notNull(),
    componentIds: jsonb('component_ids').$type<string[]>().notNull().default([]),
    postOnStatusPage: boolean('post_on_status_page').default(true).notNull(),
    // The first occurrence's local date and start time in `timezone`.
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    startTime: text('start_time').notNull(),
    timezone: text('timezone').default('UTC').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    repeat: text('repeat').$type<StatusMaintenanceRepeat>().default('none').notNull(),
    // Weekdays a weekly window runs on, 0 = Sunday.
    repeatDays: jsonb('repeat_days').$type<number[]>().notNull().default([]),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    // The current or next occurrence; null once the window has no more.
    occurrenceStartAt: timestamp('occurrence_start_at', { withTimezone: true }),
    occurrenceEndAt: timestamp('occurrence_end_at', { withTimezone: true }),
    // When the last occurrence ended.
    lastEndedAt: timestamp('last_ended_at', { withTimezone: true }),
    // The posted occurrence's incident; null for a silent window.
    incidentId: typeIdColumnNullable('status_incident')('incident_id').references(
      () => statusIncidents.id,
      { onDelete: 'set null' }
    ),
    // When subscribers were emailed about the window; set once, when it is
    // first saved with posting on. Later occurrences never email.
    announcedAt: timestamp('announced_at', { withTimezone: true }),
    createdBy: typeIdColumnNullable('principal')('created_by').references(() => principal.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('status_maintenance_windows_occurrence_end_idx').on(table.occurrenceEndAt)]
)

export const statusComponentGroupsRelations = relations(statusComponentGroups, ({ many }) => ({
  components: many(statusComponents),
}))

export const statusComponentsRelations = relations(statusComponents, ({ one, many }) => ({
  group: one(statusComponentGroups, {
    fields: [statusComponents.groupId],
    references: [statusComponentGroups.id],
  }),
  incidentLinks: many(statusIncidentComponents),
  events: many(statusComponentEvents),
  monitorState: one(statusMonitorState),
  sourceStates: many(statusMonitorSourceState),
  downtimes: many(statusMonitorDowntimes),
}))

export const statusComponentEventsRelations = relations(statusComponentEvents, ({ one }) => ({
  component: one(statusComponents, {
    fields: [statusComponentEvents.componentId],
    references: [statusComponents.id],
  }),
}))

export const statusIncidentsRelations = relations(statusIncidents, ({ one, many }) => ({
  author: one(principal, {
    fields: [statusIncidents.createdBy],
    references: [principal.id],
  }),
  updates: many(statusIncidentUpdates),
  componentLinks: many(statusIncidentComponents),
}))

export const statusIncidentUpdatesRelations = relations(statusIncidentUpdates, ({ one }) => ({
  incident: one(statusIncidents, {
    fields: [statusIncidentUpdates.incidentId],
    references: [statusIncidents.id],
  }),
  author: one(principal, {
    fields: [statusIncidentUpdates.createdBy],
    references: [principal.id],
  }),
}))

export const statusIncidentComponentsRelations = relations(statusIncidentComponents, ({ one }) => ({
  incident: one(statusIncidents, {
    fields: [statusIncidentComponents.incidentId],
    references: [statusIncidents.id],
  }),
  component: one(statusComponents, {
    fields: [statusIncidentComponents.componentId],
    references: [statusComponents.id],
  }),
}))

export const statusSubscriptionsRelations = relations(statusSubscriptions, ({ one }) => ({
  principal: one(principal, {
    fields: [statusSubscriptions.principalId],
    references: [principal.id],
  }),
}))

export const statusIncidentSubscriptionsRelations = relations(
  statusIncidentSubscriptions,
  ({ one }) => ({
    principal: one(principal, {
      fields: [statusIncidentSubscriptions.principalId],
      references: [principal.id],
    }),
    incident: one(statusIncidents, {
      fields: [statusIncidentSubscriptions.incidentId],
      references: [statusIncidents.id],
    }),
  })
)

export const statusMonitorStateRelations = relations(statusMonitorState, ({ one }) => ({
  component: one(statusComponents, {
    fields: [statusMonitorState.componentId],
    references: [statusComponents.id],
  }),
}))

export const statusMonitorSourceStateRelations = relations(statusMonitorSourceState, ({ one }) => ({
  component: one(statusComponents, {
    fields: [statusMonitorSourceState.componentId],
    references: [statusComponents.id],
  }),
}))

export const statusMonitorDowntimesRelations = relations(statusMonitorDowntimes, ({ one }) => ({
  component: one(statusComponents, {
    fields: [statusMonitorDowntimes.componentId],
    references: [statusComponents.id],
  }),
  incident: one(statusIncidents, {
    fields: [statusMonitorDowntimes.incidentId],
    references: [statusIncidents.id],
  }),
}))

export const statusMonitorLeasesRelations = relations(statusMonitorLeases, ({ one }) => ({
  source: one(statusMonitorSources, {
    fields: [statusMonitorLeases.sourceId],
    references: [statusMonitorSources.id],
  }),
}))
