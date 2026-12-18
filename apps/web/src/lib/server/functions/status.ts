/**
 * Server Functions for the Status Page product (Status Product Spec).
 *
 * Thin TanStack Start wrappers over the status domain
 * (`domains/status/index.ts`) — mirrors changelog.ts's structure: admin
 * mutations gated by permission, public reads gated by portal access + the
 * status audience ladder (§4) + the `statusPage` feature flag.
 */
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { z } from 'zod'
import type {
  PrincipalId,
  StatusComponentId,
  StatusComponentGroupId,
  StatusIncidentId,
  StatusIncidentTemplateId,
  StatusMonitorDowntimeId,
  StatusSubscriptionRequestId,
  SegmentId,
} from '@quackback/ids'
import { isTypeId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { monitorImportSchema } from '@/lib/shared/status-monitor-import'
import { EntityIdSchema, PageLimitSchema, ReorderIdsSchema } from '@/lib/shared/schemas/taxonomy'
import { requireAuth, getOptionalAuth, policyActorFromAuth } from './auth-helpers'
import { resolvePortalAccessForRequest } from './portal-access'
import {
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
  rotateHeartbeatPingUrl,
  rotateInboundWebhookUrl,
  importStatusMonitors,
  reorderStatusComponents,
  setManualStatus,
  createIncident,
  updateIncident,
  postIncidentUpdate,
  deleteIncident,
  clearStatusHistory,
  getStatusIncidentById,
  findStatusIncidentById,
  listStatusIncidents,
  startMaintenanceNow,
  getVisitorTopLevelStatus,
  listStatusIncidentTemplates,
  createStatusIncidentTemplate,
  updateStatusIncidentTemplate,
  deleteStatusIncidentTemplate,
  listStatusSubscriptions,
  getStatusSubscriptionCounts,
  addStatusSubscriberByEmail,
  importStatusSubscribersFromEmails,
  removeStatusSubscriberByAdmin,
  listAllStatusSubscribersForExport,
  listOpenIncidentFollows,
  listPendingSubscriptionRequests,
  countPendingSubscriptionRequests,
  deletePendingSubscriptionRequest,
  countActiveSubscribersForComponents,
  isStatusAudienceGranted,
  getStatusPageSnapshot,
  getPublicStatusIncident,
  getUptimeSeries,
  getOverviewMonitors,
  listIncidentHistory,
  listStatusFeedItems,
  listActiveStatusIncidents,
  rankStatusBannerItems,
  postDowntime,
  postDowntimeAsPastIncident,
  snoozeDowntime,
  dismissDowntime,
  undoDismissDowntime,
  updateDowntimeDraft,
  type DowntimePostResult,
  type DowntimeActionResult,
} from '@/lib/server/domains/status'
import type {
  StatusIncidentWithDetails,
  PublicStatusIncident,
  StatusPageSnapshot,
} from '@/lib/server/domains/status'
import {
  getStatusSettings,
  updateStatusSettings,
} from '@/lib/server/domains/settings/settings.status'
import { enforceStatusComponentLimit } from '@/lib/server/domains/settings/tier-enforce'
import {
  statusSettingsSchema,
  DEFAULT_STATUS_SETTINGS,
  isStatusPagePublished,
  type StatusSettings,
} from '@/lib/shared/status-settings'
import { monitorTestInputSchema } from '@/lib/shared/status-monitor-probe'
import { monitorSettingsSchema } from '@/lib/shared/status-monitor-config'
import { readResponseTimeSeries } from '@/lib/server/domains/status/status.response-time'
import { redactUrl } from '@/lib/server/domains/status/monitor/probe-sample'
import type { Actor } from '@/lib/server/policy/types'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { actorFromAuth, recordAuditEvent } from '@/lib/server/audit/log'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status' })

// ============================================================================
// Shared enums / serialization helpers
// ============================================================================

const componentStatusEnum = z.enum([
  'operational',
  'degraded_performance',
  'partial_outage',
  'major_outage',
  'under_maintenance',
])

const incidentOrMaintenanceStatusEnum = z.enum([
  'investigating',
  'identified',
  'monitoring',
  'resolved',
  'scheduled',
  'in_progress',
  'verifying',
  'completed',
])

const incidentKindEnum = z.enum(['incident', 'maintenance'])
const incidentImpactEnum = z.enum(['none', 'minor', 'major', 'critical', 'maintenance'])

function serializeIncident(incident: StatusIncidentWithDetails) {
  return {
    ...incident,
    scheduledStartAt: toIsoStringOrNull(incident.scheduledStartAt),
    scheduledEndAt: toIsoStringOrNull(incident.scheduledEndAt),
    startedAt: toIsoString(incident.startedAt),
    resolvedAt: toIsoStringOrNull(incident.resolvedAt),
    notifiedAt: toIsoStringOrNull(incident.notifiedAt),
    createdAt: toIsoString(incident.createdAt),
    updatedAt: toIsoString(incident.updatedAt),
    updates: incident.updates.map((u) => ({
      ...u,
      notifiedAt: toIsoStringOrNull(u.notifiedAt),
      createdAt: toIsoString(u.createdAt),
    })),
  }
}

function serializePublicIncident(incident: PublicStatusIncident) {
  return {
    ...incident,
    scheduledStartAt: toIsoStringOrNull(incident.scheduledStartAt),
    scheduledEndAt: toIsoStringOrNull(incident.scheduledEndAt),
    startedAt: toIsoString(incident.startedAt),
    resolvedAt: toIsoStringOrNull(incident.resolvedAt),
    postedAt: toIsoString(incident.postedAt),
    nextUpdateAt: toIsoStringOrNull(incident.nextUpdateAt),
    updates: incident.updates.map((u) => ({ ...u, createdAt: toIsoString(u.createdAt) })),
  }
}

function serializeSnapshot(snapshot: StatusPageSnapshot) {
  return {
    ...snapshot,
    activeIncidents: snapshot.activeIncidents.map(serializePublicIncident),
    upcomingMaintenance: snapshot.upcomingMaintenance.map(serializePublicIncident),
    recentIncidents: snapshot.recentIncidents.map((day) => ({
      ...day,
      incidents: day.incidents.map(serializePublicIncident),
    })),
    recentWindow: { ...snapshot.recentWindow, start: toIsoString(snapshot.recentWindow.start) },
  }
}

// ============================================================================
// Admin: Components / Groups (gate: STATUS_PAGE_MANAGE, except the
// publish-gated picker list)
// ============================================================================

export const listStatusComponentsAdminFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
  const [groups, ungrouped] = await Promise.all([
    listStatusComponentGroupsWithComponents(),
    listUngroupedStatusComponents(),
  ])
  const planHidden = await planHiddenStatusComponents([
    ...ungrouped,
    ...groups.flatMap((g) => g.components),
  ])
  return { groups, ungrouped, planHidden }
})

/**
 * The components the plan hides from the public page (past its cap, after the
 * grace), with the plan's name, or null when it hides none. The admin keeps
 * listing them, marked.
 */
async function planHiddenStatusComponents(
  components: { id: StatusComponentId }[]
): Promise<{ ids: StatusComponentId[]; planName: string | null } | null> {
  const { getPlanLimits, visibleStatusComponentIds } =
    await import('@/lib/server/domains/plan-limits/plan-limits.service')
  const visible = await visibleStatusComponentIds()
  if (visible === null) return null
  const ids = components.map((c) => c.id).filter((id) => !visible.includes(id))
  if (ids.length === 0) return null
  const [limits, { PLAN_CATALOGUE }] = await Promise.all([
    getPlanLimits(),
    import('@/lib/server/domains/settings/cloud/cloud.types'),
  ])
  return { ids, planName: limits.plan ? PLAN_CATALOGUE[limits.plan].name : null }
}

/** Read-only service list for the incident composers' affected-services
 *  picker. Gated on STATUS_PAGE_PUBLISH (not manage) so anyone who can report
 *  an incident can choose what it affects; id + name only, nothing a
 *  publisher couldn't already see on the overview. */
export const listStatusComponentChoicesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
  const [groups, ungrouped] = await Promise.all([
    listStatusComponentGroupsWithComponents(),
    listUngroupedStatusComponents(),
  ])
  // The Name on status page and checked URL let the maintenance editor find
  // a monitor by either and show what visitors read. A publisher may not
  // manage monitors, so the URL comes without credentials or query values.
  const choice = (c: {
    id: StatusComponentId
    name: string
    publicName: string | null
    checkConfig: { url?: string } | null
  }) => ({
    id: c.id,
    name: c.name,
    publicName: c.publicName,
    url: c.checkConfig?.url ? redactUrl(c.checkConfig.url) || null : null,
  })
  return {
    groups: groups.map((g) => ({ id: g.id, name: g.name, components: g.components.map(choice) })),
    ungrouped: ungrouped.map(choice),
  }
})

// A component is a monitor: Manual, or checked (HTTP(S), Keyword, Port, DNS,
// Heartbeat, Inbound alert). Its
// settings (`monitor`) are optional: left out, it is a manual service.
const createStatusComponentSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().nullable().optional(),
  groupId: z.string().nullable().optional(),
  status: componentStatusEnum.optional(),
  showUptime: z.boolean().optional(),
  segmentIds: z.array(z.string()).optional(),
  monitor: monitorSettingsSchema.optional(),
})

export const createStatusComponentFn = createServerFn({ method: 'POST' })
  .validator(createStatusComponentSchema)
  .handler(async ({ data }) => {
    log.debug({ name: data.name, check_type: data.monitor?.checkType }, 'create status component')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    // A hidden monitor is not a public line.
    if (data.monitor?.visibility !== 'hidden') await enforceStatusComponentLimit()
    return await createStatusComponent({
      name: data.name,
      description: data.description ?? null,
      groupId: (data.groupId ?? null) as StatusComponentGroupId | null,
      status: data.status,
      showUptime: data.showUptime,
      segmentIds: data.segmentIds as SegmentId[] | undefined,
      monitor: data.monitor,
    })
  })

const updateStatusComponentSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200).optional(),
  description: z.string().nullable().optional(),
  groupId: z.string().nullable().optional(),
  showUptime: z.boolean().optional(),
  segmentIds: z.array(z.string()).optional(),
  monitor: monitorSettingsSchema.optional(),
})

export const updateStatusComponentFn = createServerFn({ method: 'POST' })
  .validator(updateStatusComponentSchema)
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id }, 'update status component')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await updateStatusComponent(data.id as StatusComponentId, {
      name: data.name,
      description: data.description,
      groupId:
        data.groupId === undefined ? undefined : (data.groupId as StatusComponentGroupId | null),
      showUptime: data.showUptime,
      segmentIds: data.segmentIds as SegmentId[] | undefined,
      monitor: data.monitor,
    })
  })

const setStatusMonitorPausedSchema = z.object({ id: z.string(), paused: z.boolean() })

/** Pause or resume a checked monitor's checks. */
export const setStatusMonitorPausedFn = createServerFn({ method: 'POST' })
  .validator(setStatusMonitorPausedSchema)
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id, paused: data.paused }, 'pause status monitor')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await setStatusMonitorPaused(data.id as StatusComponentId, data.paused)
  })

/**
 * Issue a new ping URL for a Heartbeat monitor; the old one stops working at
 * once. The new URL is returned this once.
 */
export const rotateStatusHeartbeatPingUrlFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id }, 'rotate heartbeat ping url')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await rotateHeartbeatPingUrl(data.id as StatusComponentId)
  })

/**
 * Issue a new webhook URL for an Inbound alert monitor; the old one stops
 * working at once. The new URL is returned this once.
 */
export const rotateStatusInboundWebhookUrlFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id }, 'rotate inbound alert webhook url')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await rotateInboundWebhookUrl(data.id as StatusComponentId)
  })

/**
 * Import monitors from a CSV or JSON file: every row checked, then created
 * unless it is a dry run or anything is wrong. What is wrong comes back in
 * the result, by row.
 */
export const importStatusMonitorsFn = createServerFn({ method: 'POST' })
  .validator(monitorImportSchema)
  .handler(async ({ data }) => {
    log.debug({ format: data.format, dry_run: data.dryRun ?? false }, 'import status monitors')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await importStatusMonitors(data)
  })

const idSchema = EntityIdSchema
const reorderIdsSchema = ReorderIdsSchema

export const deleteStatusComponentFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id }, 'delete status component')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await deleteStatusComponent(data.id as StatusComponentId)
    return { success: true }
  })

export const reorderStatusComponentsFn = createServerFn({ method: 'POST' })
  .validator(reorderIdsSchema)
  .handler(async ({ data }) => {
    log.debug({ count: data.ids.length }, 'reorder status components')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await reorderStatusComponents(data.ids as StatusComponentId[])
    return { success: true }
  })

const setStatusComponentStatusSchema = z.object({
  id: z.string(),
  status: componentStatusEnum,
})

export const setStatusComponentStatusFn = createServerFn({ method: 'POST' })
  .validator(setStatusComponentStatusSchema)
  .handler(async ({ data }) => {
    log.debug({ component_id: data.id, status: data.status }, 'set status component status')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await setManualStatus(data.id as StatusComponentId, data.status, 'manual')
    return { success: true }
  })

const createStatusGroupSchema = z.object({
  name: z.string().min(1).max(200),
  collapsed: z.boolean().optional(),
  shareIncident: z.boolean().optional(),
})

export const createStatusGroupFn = createServerFn({ method: 'POST' })
  .validator(createStatusGroupSchema)
  .handler(async ({ data }) => {
    log.debug({ name: data.name }, 'create status group')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await createStatusComponentGroup({
      name: data.name,
      collapsed: data.collapsed,
      shareIncident: data.shareIncident,
    })
  })

const updateStatusGroupSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200).optional(),
  collapsed: z.boolean().optional(),
  shareIncident: z.boolean().optional(),
})

export const updateStatusGroupFn = createServerFn({ method: 'POST' })
  .validator(updateStatusGroupSchema)
  .handler(async ({ data }) => {
    log.debug({ group_id: data.id }, 'update status group')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await updateStatusComponentGroup(data.id as StatusComponentGroupId, {
      name: data.name,
      collapsed: data.collapsed,
      shareIncident: data.shareIncident,
    })
    return { success: true }
  })

export const deleteStatusGroupFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ group_id: data.id }, 'delete status group')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await deleteStatusComponentGroup(data.id as StatusComponentGroupId)
    return { success: true }
  })

export const reorderStatusGroupsFn = createServerFn({ method: 'POST' })
  .validator(reorderIdsSchema)
  .handler(async ({ data }) => {
    log.debug({ count: data.ids.length }, 'reorder status groups')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await reorderStatusComponentGroups(data.ids as StatusComponentGroupId[])
    return { success: true }
  })

// ============================================================================
// Admin: Incidents / Maintenance (gate: STATUS_PAGE_PUBLISH)
// ============================================================================

const affectedComponentSchema = z.object({
  componentId: z.string(),
  componentStatus: componentStatusEnum,
})

const createStatusIncidentSchema = z.object({
  kind: incidentKindEnum,
  title: z.string().min(1).max(200),
  status: incidentOrMaintenanceStatusEnum,
  impact: incidentImpactEnum.optional(),
  impactOverride: z.boolean().optional(),
  affectedComponents: z.array(affectedComponentSchema).min(1),
  body: z.string().min(1),
  scheduledStartAt: z.coerce.date().nullable().optional(),
  scheduledEndAt: z.coerce.date().nullable().optional(),
  autoStart: z.boolean().optional(),
  autoComplete: z.boolean().optional(),
  backfill: z.object({ startedAt: z.coerce.date(), resolvedAt: z.coerce.date() }).optional(),
  notifySubscribers: z.boolean().optional(),
  templateId: z.string().optional(),
})

export const createStatusIncidentFn = createServerFn({ method: 'POST' })
  .validator(createStatusIncidentSchema)
  .handler(async ({ data }) => {
    log.debug({ kind: data.kind, title: data.title }, 'create status incident')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const incident = await createIncident(
      {
        kind: data.kind,
        title: data.title,
        status: data.status,
        impact: data.impact,
        impactOverride: data.impactOverride,
        affectedComponents: data.affectedComponents.map((c) => ({
          componentId: c.componentId as StatusComponentId,
          componentStatus: c.componentStatus,
        })),
        body: data.body,
        scheduledStartAt: data.scheduledStartAt,
        scheduledEndAt: data.scheduledEndAt,
        autoStart: data.autoStart,
        autoComplete: data.autoComplete,
        backfill: data.backfill,
        notifySubscribers: data.notifySubscribers,
        templateId: data.templateId as StatusIncidentTemplateId | undefined,
      },
      { principalId: auth.principal.id }
    )
    return serializeIncident(incident)
  })

const updateStatusIncidentSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(200).optional(),
  impact: incidentImpactEnum.optional(),
  impactOverride: z.boolean().optional(),
  affectedComponents: z.array(affectedComponentSchema).optional(),
  scheduledStartAt: z.coerce.date().nullable().optional(),
  scheduledEndAt: z.coerce.date().nullable().optional(),
  autoStart: z.boolean().optional(),
  autoComplete: z.boolean().optional(),
})

export const updateStatusIncidentFn = createServerFn({ method: 'POST' })
  .validator(updateStatusIncidentSchema)
  .handler(async ({ data }) => {
    log.debug({ incident_id: data.id }, 'update status incident')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const incident = await updateIncident(data.id as StatusIncidentId, {
      title: data.title,
      impact: data.impact,
      impactOverride: data.impactOverride,
      affectedComponents: data.affectedComponents?.map((c) => ({
        componentId: c.componentId as StatusComponentId,
        componentStatus: c.componentStatus,
      })),
      scheduledStartAt: data.scheduledStartAt,
      scheduledEndAt: data.scheduledEndAt,
      autoStart: data.autoStart,
      autoComplete: data.autoComplete,
    })
    return serializeIncident(incident)
  })

const postStatusIncidentUpdateSchema = z.object({
  id: z.string(),
  status: incidentOrMaintenanceStatusEnum,
  body: z.string().min(1),
  skipRestore: z.boolean().optional(),
  templateId: z.string().optional(),
  notifySubscribers: z.boolean().optional(),
})

export const postStatusIncidentUpdateFn = createServerFn({ method: 'POST' })
  .validator(postStatusIncidentUpdateSchema)
  .handler(async ({ data }) => {
    log.debug({ incident_id: data.id, status: data.status }, 'post status incident update')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const incident = await postIncidentUpdate(
      data.id as StatusIncidentId,
      {
        status: data.status,
        body: data.body,
        skipRestore: data.skipRestore,
        templateId: data.templateId as StatusIncidentTemplateId | undefined,
        notifySubscribers: data.notifySubscribers,
      },
      { principalId: auth.principal.id }
    )
    return serializeIncident(incident)
  })

export const deleteStatusIncidentFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ incident_id: data.id }, 'delete status incident')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    await deleteIncident(data.id as StatusIncidentId)
    return { success: true }
  })

/** Danger-zone reset: clears resolved incidents + uptime history (Status
 *  Product Spec §8). Gated on STATUS_PAGE_MANAGE — reshaping the page, not
 *  posting to it. */
export const clearStatusHistoryFn = createServerFn({ method: 'POST' }).handler(async () => {
  log.info('clear status history')
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
  return await clearStatusHistory()
})

// ============================================================================
// Admin: a monitor's Not posted incident (gate: STATUS_PAGE_PUBLISH).
// Refusals come back as values: Post twice, Snooze after it posted, and the
// like are answers the caller shows, not errors.
// ============================================================================

const downtimeIdSchema = z.object({ id: z.string() })
const postDowntimeSchema = downtimeIdSchema.extend({ notifySubscribers: z.boolean().optional() })
const snoozeDowntimeSchema = downtimeIdSchema.extend({ until: z.coerce.date() })

/** A result for the wire: a refusal's time as an ISO string. */
function serializeDowntimeResult(result: DowntimePostResult | DowntimeActionResult) {
  if (!result.ok && result.code === 'ALREADY_POSTED') {
    return { ...result, postedAt: toIsoStringOrNull(result.postedAt) }
  }
  return result
}

/** Post: publish a monitor's ongoing Not posted incident now (one click, no confirm). */
export const postStatusDowntimeFn = createServerFn({ method: 'POST' })
  .validator(postDowntimeSchema)
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'post status downtime')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(
      await postDowntime(data.id as StatusMonitorDowntimeId, auth.principal.id, {
        notifySubscribers: data.notifySubscribers,
      })
    )
  })

/** Post as past incident: a Not posted incident that already recovered, resolved. */
export const postStatusDowntimeAsPastIncidentFn = createServerFn({ method: 'POST' })
  .validator(postDowntimeSchema)
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'post status downtime as past incident')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(
      await postDowntimeAsPastIncident(data.id as StatusMonitorDowntimeId, auth.principal.id, {
        notifySubscribers: data.notifySubscribers,
      })
    )
  })

/** Snooze until a time: it posts then if the monitor is still down. Refused (HELD) for one that does not post by itself. */
export const snoozeStatusDowntimeFn = createServerFn({ method: 'POST' })
  .validator(snoozeDowntimeSchema)
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'snooze status downtime')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(
      await snoozeDowntime(data.id as StatusMonitorDowntimeId, auth.principal.id, data.until)
    )
  })

/** Not an outage: dismiss a Not posted incident. */
export const dismissStatusDowntimeFn = createServerFn({ method: 'POST' })
  .validator(downtimeIdSchema)
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'dismiss status downtime')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(
      await dismissDowntime(data.id as StatusMonitorDowntimeId, auth.principal.id)
    )
  })

/** Undo Not an outage. */
export const undoDismissStatusDowntimeFn = createServerFn({ method: 'POST' })
  .validator(downtimeIdSchema)
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'undo dismiss status downtime')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(await undoDismissDowntime(data.id as StatusMonitorDowntimeId))
  })

/** Edit a Not posted incident's draft. Editing does not stop the clock. */
export const updateStatusDowntimeDraftFn = createServerFn({ method: 'POST' })
  .validator(
    downtimeIdSchema.extend({
      title: z.string().trim().min(1).max(200),
      body: z.string().trim().min(1).max(5000),
    })
  )
  .handler(async ({ data }) => {
    log.debug({ downtime_id: data.id }, 'update status downtime draft')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return serializeDowntimeResult(
      await updateDowntimeDraft(data.id as StatusMonitorDowntimeId, {
        title: data.title,
        body: data.body,
      })
    )
  })

export const getStatusIncidentAdminFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ incident_id: data.id }, 'get status incident admin')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    // null, not a thrown 404, for an incident that was deleted or never
    // existed: the editor shows that as "not found" and keeps its error state
    // (with retry) for failures that are worth retrying.
    const incident = await findStatusIncidentById(data.id as StatusIncidentId)
    if (!incident) return null

    // The publish row's "emailed N subscribers": the number the send
    // recorded (notifiedRecipientCount) when there is one. A row published
    // before it was recorded, or whose send has not run yet, gets an estimate
    // instead: the active pool for the affected components among those who
    // had subscribed by then. It cannot see whom the send skipped or who has
    // left since, so the editor hedges it ("~N"). A row published with
    // "Email subscribers" off is stamped notified_at without a send, so it
    // has no recipients.
    let notifiedSubscriberCount: number | null = null
    if (
      incident.notifiedRecipientCount === null &&
      incident.notifySubscribers &&
      incident.notifiedAt &&
      !incident.backfilled
    ) {
      notifiedSubscriberCount = await countActiveSubscribersForComponents(
        incident.affectedComponents.map((c) => c.componentId),
        incident.notifiedAt
      )
    }

    return { ...serializeIncident(incident), notifiedSubscriberCount }
  })

const listStatusIncidentsAdminSchema = z.object({
  kind: incidentKindEnum.optional(),
  state: z.enum(['active', 'resolved', 'all']).optional(),
  search: z.string().trim().max(200).optional(),
  cursor: z.string().optional(),
  limit: PageLimitSchema,
})

export const listStatusIncidentsAdminFn = createServerFn({ method: 'GET' })
  .validator(listStatusIncidentsAdminSchema)
  .handler(async ({ data }) => {
    log.debug({ kind: data.kind, state: data.state }, 'list status incidents admin')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const result = await listStatusIncidents({
      kind: data.kind,
      state: data.state,
      search: data.search,
      cursor: data.cursor,
      limit: data.limit,
    })
    return { ...result, items: result.items.map(serializeIncident) }
  })

const getStatusUptimeAdminSchema = z.object({
  componentIds: z.array(z.string()).min(1),
  windowDays: z.number().int().positive().max(365).optional(),
})

/** Uptime series for the Services manager's inline strips. Not the
 *  viewer-gated public fn (it returns [] when the page is disabled, and
 *  admins need this precisely while configuring a disabled page). */
export const getStatusUptimeAdminFn = createServerFn({ method: 'GET' })
  .validator(getStatusUptimeAdminSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const actor = await policyActorFromAuth(auth)
    return await getUptimeSeries(actor, data.componentIds as StatusComponentId[], data.windowDays, {
      admin: true,
    })
  })

// ============================================================================
// Admin: Monitors (gate: STATUS_PAGE_MANAGE)
// ============================================================================

/**
 * Test now on the monitor form: runs the check once (a URL, a host and port,
 * or a DNS name), inline, and returns the result for display. Writes
 * nothing. On a saved HTTP(S) monitor's form, `monitorId` adds its stored
 * secret headers (same site only). Refusals (plan, rate
 * limit) come back as values; see `domains/status/monitor/test-now.ts`.
 */
export const testStatusMonitorNowFn = createServerFn({ method: 'POST' })
  .validator(
    monitorTestInputSchema.and(
      z.object({
        monitorId: z.string().optional(),
        // Edits can remove one saved header while retaining the others.
        retainedSecretHeaders: z.array(z.string().min(1).max(128)).max(20).optional(),
      })
    )
  )
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const { runTestNow } = await import('@/lib/server/domains/status/monitor/test-now')
    const { monitorId, retainedSecretHeaders, ...request } = data
    return await runTestNow(
      request,
      auth.principal.id,
      monitorId as StatusComponentId | undefined,
      retainedSecretHeaders
    )
  })

// ============================================================================
// Admin: Overview + maintenance start-now (gate: STATUS_PAGE_PUBLISH — the
// on-call landing surfaces; the floor permission of anyone running incidents)
// ============================================================================

const UPTIME_DAYS = 30

/**
 * Everything the admin Overview needs in one round trip: what visitors see
 * now, every monitor's state, the Not posted incidents waiting on a decision
 * (with what Post would publish), active incidents, maintenance in progress
 * and ahead, recent incidents and uptime over 30 days. Deliberately NOT the
 * viewer-scoped `getStatusPageSnapshot`/`getStatusUptimeFn` path: those
 * 404/empty when `statusSettings.enabled` is false, and admins need the
 * overview precisely to see and fix a disabled page.
 */
export const getStatusOverviewAdminFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })

  // An open window is either running now (live, like an open incident) or
  // still ahead; only the latter is upcoming. Each is its own capped list,
  // so windows still ahead can never push a running one off the overview,
  // and the upcoming list is the soonest windows, soonest first.
  const [groups, ungrouped, incidents, runningMaintenance, scheduledMaintenance, recent, settings] =
    await Promise.all([
      listStatusComponentGroupsWithComponents(),
      listUngroupedStatusComponents(),
      listStatusIncidents({ kind: 'incident', state: 'active', limit: 20 }),
      listStatusIncidents({
        kind: 'maintenance',
        state: 'active',
        statuses: ['in_progress', 'verifying'],
        limit: 20,
      }),
      listStatusIncidents({
        kind: 'maintenance',
        state: 'active',
        statuses: ['scheduled'],
        order: 'soonest',
        limit: 20,
      }),
      listStatusIncidents({ kind: 'incident', state: 'resolved', limit: 3 }),
      getStatusSettings(),
    ])
  const allComponents = [...ungrouped, ...groups.flatMap((g) => g.components)]

  // Uptime via a policy actor for the authed admin (team actors bypass
  // segment gates, so this sees every component).
  const actor = await policyActorFromAuth(auth)
  const [{ monitors, decisions }, uptime, topLevelStatus] = await Promise.all([
    getOverviewMonitors(allComponents),
    allComponents.length > 0
      ? getUptimeSeries(
          actor,
          allComponents.map((c) => c.id),
          UPTIME_DAYS,
          { admin: true }
        )
      : Promise.resolve([]),
    // What an anonymous visitor sees: gated services and those the plan
    // hides don't count.
    getVisitorTopLevelStatus(),
  ])

  // Each day's uptime is the mean over every service measured that day,
  // oldest day first.
  const byDay = new Map<string, number[]>()
  for (const day of uptime.flatMap((s) => s.days)) {
    if (day.uptimePct === null) continue
    byDay.set(day.date, [...(byDay.get(day.date) ?? []), day.uptimePct])
  }
  const uptimeDays = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, pcts]) => ({ date, uptimePct: pcts.reduce((a, b) => a + b, 0) / pcts.length }))
  const uptime30d =
    uptimeDays.length > 0
      ? uptimeDays.reduce((sum, d) => sum + d.uptimePct, 0) / uptimeDays.length
      : null

  return {
    enabled: settings.enabled,
    topLevelStatus,
    monitors,
    decisions,
    activeIncidents: incidents.items.map(serializeIncident),
    liveMaintenance: runningMaintenance.items.map(serializeIncident),
    upcomingMaintenance: scheduledMaintenance.items.map(serializeIncident),
    recentIncidents: recent.items.map((i) => ({
      id: i.id,
      title: i.title,
      startedAt: toIsoString(i.startedAt),
      resolvedAt: toIsoStringOrNull(i.resolvedAt),
    })),
    uptime30d,
    uptimeDays,
  }
})

/** Start a scheduled maintenance window immediately (pulls the start bound to
 *  now so component statuses apply and the auto-complete job reschedules). */
export const startStatusMaintenanceNowFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ incident_id: data.id }, 'start status maintenance now')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    await startMaintenanceNow(data.id as StatusIncidentId)
    const incident = await getStatusIncidentById(data.id as StatusIncidentId)
    return serializeIncident(incident)
  })

// ============================================================================
// Admin: Templates (list gate: STATUS_PAGE_PUBLISH — the incident composer's
// template picker is contributor territory; CRUD stays STATUS_PAGE_MANAGE)
// ============================================================================

export const listStatusIncidentTemplatesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
  return await listStatusIncidentTemplates()
})

const createStatusTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  body: z.string().min(1),
  impact: incidentImpactEnum.optional(),
  componentIds: z.array(z.string()).optional(),
})

export const createStatusIncidentTemplateFn = createServerFn({ method: 'POST' })
  .validator(createStatusTemplateSchema)
  .handler(async ({ data }) => {
    log.debug({ name: data.name }, 'create status incident template')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await createStatusIncidentTemplate({
      name: data.name,
      title: data.title,
      body: data.body,
      impact: data.impact,
      componentIds: data.componentIds as StatusComponentId[] | undefined,
    })
  })

const updateStatusTemplateSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(200).optional(),
  body: z.string().min(1).optional(),
  impact: incidentImpactEnum.optional(),
  componentIds: z.array(z.string()).optional(),
})

export const updateStatusIncidentTemplateFn = createServerFn({ method: 'POST' })
  .validator(updateStatusTemplateSchema)
  .handler(async ({ data }) => {
    log.debug({ template_id: data.id }, 'update status incident template')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await updateStatusIncidentTemplate(data.id as StatusIncidentTemplateId, {
      name: data.name,
      title: data.title,
      body: data.body,
      impact: data.impact,
      componentIds: data.componentIds as StatusComponentId[] | undefined,
    })
  })

export const deleteStatusIncidentTemplateFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.debug({ template_id: data.id }, 'delete status incident template')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    await deleteStatusIncidentTemplate(data.id as StatusIncidentTemplateId)
    return { success: true }
  })

// ============================================================================
// Admin: Subscribers (gate: STATUS_PAGE_MANAGE)
// ============================================================================

const listStatusSubscriptionsSchema = z.object({
  cursor: z.string().optional(),
  limit: PageLimitSchema,
  search: z.string().trim().max(200).optional(),
})

export const listStatusSubscriptionsAdminFn = createServerFn({ method: 'GET' })
  .validator(listStatusSubscriptionsSchema)
  .handler(async ({ data }) => {
    log.debug({ cursor: data.cursor, limit: data.limit }, 'list status subscriptions admin')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const result = await listStatusSubscriptions({
      cursor: data.cursor,
      limit: data.limit,
      search: data.search,
    })
    return {
      ...result,
      items: result.items.map((item) => ({
        ...item,
        createdAt: toIsoString(item.createdAt),
        unsubscribedAt: toIsoStringOrNull(item.unsubscribedAt),
      })),
    }
  })

export const getStatusSubscriptionCountsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
  const [counts, pending] = await Promise.all([
    getStatusSubscriptionCounts(),
    countPendingSubscriptionRequests(),
  ])
  return { ...counts, pending }
})

const addStatusSubscriberSchema = z.object({ email: z.string().trim().email() })

/** Manually subscribe an existing account by email (admin add flow). 404s a
 *  clear message when no account matches; never creates a portal account.
 *  `subscribed: false` means the person had unsubscribed and was skipped. */
export const addStatusSubscriberFn = createServerFn({ method: 'POST' })
  .validator(addStatusSubscriberSchema)
  .handler(async ({ data }) => {
    log.debug({ email: data.email }, 'add status subscriber')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const { subscribed } = await addStatusSubscriberByEmail(data.email)
    return { success: true, subscribed }
  })

const importStatusSubscribersSchema = z.object({
  emails: z.array(z.string()).max(5000),
})

/** Admin CSV bulk import of subscriber emails. Matches EXISTING accounts only;
 *  unmatched emails, and people who unsubscribed, are reported as skipped
 *  (the consent copy is shown in the UI before this runs — the manage gate
 *  bounds who can reach it). */
export const importStatusSubscribersFn = createServerFn({ method: 'POST' })
  .validator(importStatusSubscribersSchema)
  .handler(async ({ data }) => {
    log.info({ count: data.emails.length }, 'import status subscribers from CSV')
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    return await importStatusSubscribersFromEmails(data.emails)
  })

const removeStatusSubscriberSchema = z.object({ principalId: z.string().min(1) })

/** Admin Remove on one subscriber (the list row action). Keeps the rows and
 *  sets the opt-out on the person's subscription and incident follows, so
 *  `removed: false` means the person had already opted out. */
export const removeStatusSubscriberFn = createServerFn({ method: 'POST' })
  .validator(removeStatusSubscriberSchema)
  .handler(async ({ data }) => {
    log.debug({ principal_id: data.principalId }, 'remove status subscriber')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const { removed } = await removeStatusSubscriberByAdmin(data.principalId as PrincipalId)
    if (removed) {
      await recordAuditEvent({
        event: 'status.subscriber.removed',
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        target: { type: 'principal', id: data.principalId },
      })
    }
    return { success: true, removed }
  })

/** The people following an incident that is still open, for the admin. */
export const listStatusIncidentFollowsAdminFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const rows = await listOpenIncidentFollows()
    return rows.map((r) => ({ ...r, createdAt: toIsoString(r.createdAt) }))
  }
)

/** Email subscriptions still waiting for their owner to confirm them. */
export const listStatusSubscriptionRequestsAdminFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const rows = await listPendingSubscriptionRequests()
    return rows.map((r) => ({
      ...r,
      createdAt: toIsoString(r.createdAt),
      expiresAt: toIsoString(r.expiresAt),
    }))
  }
)

const removeStatusSubscriptionRequestSchema = z.object({ id: z.string().min(1) })

/** Withdraw an email subscription that is waiting to be confirmed: its link stops working. */
export const removeStatusSubscriptionRequestFn = createServerFn({ method: 'POST' })
  .validator(removeStatusSubscriptionRequestSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    if (!isTypeId(data.id, 'status_sub_req')) return { success: true, removed: false }
    return {
      success: true,
      ...(await deletePendingSubscriptionRequest(data.id as StatusSubscriptionRequestId)),
    }
  })

/** Full unpaginated subscriber set for the client-side CSV export. The
 *  paginated list fn caps at 100/page, so exporting needs a dedicated read. */
export const exportStatusSubscribersAdminFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const rows = await listAllStatusSubscribersForExport()
    return rows.map((r) => ({
      ...r,
      createdAt: toIsoString(r.createdAt),
      unsubscribedAt: toIsoStringOrNull(r.unsubscribedAt),
    }))
  }
)

// ============================================================================
// Admin: Settings (gate: STATUS_PAGE_MANAGE)
// ============================================================================

export const getStatusSettingsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
  return await getStatusSettings()
})

export const updateStatusSettingsFn = createServerFn({ method: 'POST' })
  .validator(statusSettingsSchema)
  .handler(async ({ data }) => {
    log.debug(data, 'update status settings')
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const { withEmailSwitchAudit } =
      await import('@/lib/server/domains/settings/settings.email-switches')
    return await withEmailSwitchAudit(
      { auditActor: actorFromAuth(auth) },
      ['status.incident_or_maintenance'],
      () => updateStatusSettings(data)
    )
  })

// ============================================================================
// Public Server Functions (viewer-scoped)
// ============================================================================

export interface StatusPageGateResult {
  available: boolean
  actor: Actor
  settings: StatusSettings
}

/**
 * Composes every gate the public status surfaces must pass, in order:
 *
 *   1. Portal access (a private portal must not leak status data to a caller
 *      the portal-access resolver denies — same outer gate as changelog).
 *   2. Published state via `isStatusPagePublished` (`statusPage` flag AND
 *      `statusSettings.enabled !== false`, so a legacy unpublished page
 *      stays dark until the General Status toggle is flipped).
 *   3. The status audience ladder (§4): public / authenticated / segments.
 *
 * Never throws; callers translate `available: false` into the shape their
 * endpoint contract expects (404 for a single-entity read, empty list/array
 * for a collection read) — mirrors `getPublicChangelogFn` / `listPublicChangelogsFn`.
 * Subscribing asks it too (`status-subscriptions.ts`), so nobody the page
 * turns away can follow it.
 */
export const resolveStatusPageGate = createServerOnlyFn(async function resolveStatusPageGate(
  /** The caller, when it isn't the cookie session (the widget's Bearer
   *  caller, from `getOptionalWidgetAuth`). Read from the cookie when omitted. */
  authCtx?: Awaited<ReturnType<typeof getOptionalAuth>>
): Promise<StatusPageGateResult> {
  const access = await resolvePortalAccessForRequest()
  if (!access.granted) {
    return { available: false, actor: ANONYMOUS_ACTOR, settings: DEFAULT_STATUS_SETTINGS }
  }

  const settings = await getStatusSettings()
  const actor = await policyActorFromAuth(authCtx === undefined ? await getOptionalAuth() : authCtx)

  const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
  if (!isStatusPagePublished({ statusPage: await isFeatureEnabled('statusPage') }, settings)) {
    return { available: false, actor, settings }
  }

  if (!isStatusAudienceGranted(actor, settings)) {
    return { available: false, actor, settings }
  }

  return { available: true, actor, settings }
})

/**
 * `resolveStatusPageGate` for a visitor with no session, whoever the request
 * is from: what an embedded status badge may show. A private portal turns
 * every anonymous visitor away; a portal whose settings cannot be read
 * fails closed, except on a fresh install with no settings row, which the
 * portal treats as public. Never throws.
 */
export const resolveAnonymousStatusPageGate = createServerOnlyFn(
  async function resolveAnonymousStatusPageGate(): Promise<boolean> {
    try {
      const { getPortalConfig, isFeatureEnabled } =
        await import('@/lib/server/domains/settings/settings.service')
      const portal = await getPortalConfig().catch((err: unknown) => {
        if (err instanceof NotFoundError) return null
        throw err
      })
      if (portal?.access?.visibility === 'private') return false
      const settings = await getStatusSettings()
      return (
        isStatusPagePublished({ statusPage: await isFeatureEnabled('statusPage') }, settings) &&
        isStatusAudienceGranted(ANONYMOUS_ACTOR, settings)
      )
    } catch (err) {
      log.error({ err }, 'anonymous status page gate failed, failing closed')
      return false
    }
  }
)

/**
 * The messenger's status banner for the widget's caller: the active incidents
 * and in-progress maintenance they can see on the status page that the
 * workspace's banner setting shows, most severe first (the widget leads with
 * the first one the visitor has not dismissed). Null whenever the page would
 * turn them away, the banner is off, or nothing is wrong, so the widget shows
 * nothing.
 */
export const runGetWidgetStatusBanner = createServerOnlyFn(async function runGetWidgetStatusBanner(
  authCtx: Awaited<ReturnType<typeof getOptionalAuth>>
) {
  const gate = await resolveStatusPageGate(authCtx)
  if (!gate.available || gate.settings.messengerBanner === 'off') return null
  const items = rankStatusBannerItems(
    await listActiveStatusIncidents(gate.actor),
    gate.settings.messengerBanner
  )
  if (items.length === 0) return null
  return { items: items.map((item) => ({ ...item, updatedAt: toIsoString(item.updatedAt) })) }
})

/** Full public status page: component tree, active incidents/maintenance,
 *  and recent history — gated per `resolveStatusPageGate`. */
export const getStatusPageFn = createServerFn({ method: 'GET' }).handler(async () => {
  const gate = await resolveStatusPageGate()
  if (!gate.available) {
    throw new NotFoundError('STATUS_PAGE_NOT_FOUND', 'Status page not found')
  }

  const snapshot = await getStatusPageSnapshot(gate.actor, gate.settings)

  // Uptime bars ship in the page payload (not a separate client fetch): the
  // series is small (90 days × visible components), so folding it in here
  // SSRs the bars with no request waterfall and no client-side flash.
  const components = [
    ...snapshot.ungroupedComponents,
    ...snapshot.groups.flatMap((g) => g.components),
  ]
  const uptimeComponentIds = components.filter((c) => c.showUptime).map((c) => c.id)
  // Response time only for the monitors whose chart is turned on (off by
  // default), so a page without one carries nothing extra.
  const chartedIds = components.filter((c) => c.showResponseTime).map((c) => c.id)
  const [uptime, responseTime] = await Promise.all([
    uptimeComponentIds.length ? getUptimeSeries(gate.actor, uptimeComponentIds) : [],
    chartedIds.length ? readResponseTimeSeries(chartedIds) : [],
  ])

  return {
    snapshot: serializeSnapshot(snapshot),
    settings: {
      pageDescription: gate.settings.pageDescription,
      audience: gate.settings.audience,
    },
    uptime,
    responseTime,
  }
})

const getStatusIncidentPublicSchema = z.object({ id: z.string() })

/** A single incident/maintenance window (public view) — 404s the same way
 *  for "gated out" and "genuinely missing" (Status Product Spec §4). */
export const getStatusIncidentPublicFn = createServerFn({ method: 'GET' })
  .validator(getStatusIncidentPublicSchema)
  .handler(async ({ data }) => {
    const gate = await resolveStatusPageGate()
    if (!gate.available) {
      throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', `Status incident ${data.id} not found`)
    }

    const incident = await getPublicStatusIncident(gate.actor, data.id as StatusIncidentId)
    if (!incident) {
      throw new NotFoundError('STATUS_INCIDENT_NOT_FOUND', `Status incident ${data.id} not found`)
    }

    return serializePublicIncident(incident)
  })

const getStatusUptimeSchema = z.object({
  componentIds: z.array(z.string()).min(1),
  // The page shows 90 days; visitors are served from its kept series.
  windowDays: z.number().int().positive().max(90).optional(),
})

/** Uptime bars for a set of components — returns an empty array (not an
 *  error) when the page is gated out, matching `listPublicChangelogsFn`. */
export const getStatusUptimeFn = createServerFn({ method: 'GET' })
  .validator(getStatusUptimeSchema)
  .handler(async ({ data }) => {
    const gate = await resolveStatusPageGate()
    if (!gate.available) return []

    return await getUptimeSeries(
      gate.actor,
      data.componentIds as StatusComponentId[],
      data.windowDays
    )
  })

const listStatusHistorySchema = z.object({
  cursor: z.string().optional(),
  limit: PageLimitSchema,
  /** The page snapshot's `recentWindow.start`: history continues after the
   *  incidents the page already lists. */
  before: z.iso.datetime().optional(),
})

/** Paginated resolved-incident history (public view). */
export const listStatusHistoryFn = createServerFn({ method: 'GET' })
  .validator(listStatusHistorySchema)
  .handler(async ({ data }) => {
    const gate = await resolveStatusPageGate()
    if (!gate.available) {
      return { items: [], nextCursor: null, hasMore: false }
    }

    const result = await listIncidentHistory(gate.actor, {
      cursor: data.cursor,
      limit: data.limit,
      before: data.before ? new Date(data.before) : undefined,
    })
    return { ...result, items: result.items.map(serializePublicIncident) }
  })

const listStatusFeedSchema = z.object({
  limit: PageLimitSchema,
})

/** The status RSS feed's items (public view): open incidents, scheduled and
 *  in-progress maintenance, then recently resolved items, newest activity
 *  first. Empty (not an error) when the page is gated out, like the history. */
export const listStatusFeedFn = createServerFn({ method: 'GET' })
  .validator(listStatusFeedSchema)
  .handler(async ({ data }) => {
    const gate = await resolveStatusPageGate()
    if (!gate.available) return []

    const items = await listStatusFeedItems(gate.actor, data.limit)
    return items.map((incident) => ({
      ...serializePublicIncident(incident),
      detailsEditedAt: toIsoStringOrNull(incident.detailsEditedAt),
    }))
  })
