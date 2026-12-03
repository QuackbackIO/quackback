/**
 * Shared response-serialization helpers for the /api/v1/status/* routes.
 * Not a route itself (the `-` prefix opts it out of file-based routing).
 */
import { PERMISSIONS } from '@/lib/shared/permissions'
import type {
  StatusComponentRow,
  PublicStatusComponent,
  PublicStatusIncident,
  StatusIncidentWithDetails,
} from '@/lib/server/domains/status'

/**
 * Who may read the admin status shapes over REST (services with their
 * segment ids, incidents with their audit fields): a teammate who manages the
 * status page or posts to it, the same people the admin screens serve. The
 * public snapshot (`/status/summary`) needs only the read scope.
 */
export const STATUS_PAGE_READ_PERMISSIONS = [
  PERMISSIONS.STATUS_PAGE_PUBLISH,
  PERMISSIONS.STATUS_PAGE_MANAGE,
] as const

/**
 * Admin-facing monitor shape (list/create/update/get responses). `checkConfig`
 * is what a checked monitor checks, with the names of its secret headers but
 * never their values, and only for a key that holds `status_page.manage`.
 */
export function serializeStatusComponent(row: StatusComponentRow, viewer: { manage: boolean }) {
  return {
    id: row.id,
    groupId: row.groupId,
    name: row.name,
    description: row.description,
    status: row.status,
    position: row.position,
    showUptime: row.showUptime,
    segmentIds: row.segmentIds,
    checkType: row.checkType,
    visibility: row.visibility,
    publicName: row.publicName,
    paused: Boolean(row.pausedAt),
    intervalSeconds: row.intervalSeconds,
    publishMode: row.publishMode,
    downStatus: row.downStatus,
    escalationMinutes: row.escalationMinutes,
    slowThresholdMs: row.slowThresholdMs,
    slowAsDegraded: row.slowAsDegraded,
    showResponseTime: row.showResponseTime,
    checkSources: row.checkSources,
    downQuorum: row.downQuorum,
    graceSeconds: row.graceSeconds,
    ...(viewer.manage && {
      checkConfig: row.checkConfig,
      inboundAlert: row.inboundAlert,
      downAlertRecipients: row.downAlertRecipients,
      upAlertRecipients: row.upAlertRecipients,
    }),
    // Issued by this request (create, a switch to Heartbeat or Inbound alert); never shown again.
    ...(viewer.manage && row.pingUrl && { pingUrl: row.pingUrl }),
    ...(viewer.manage && row.webhookUrl && { webhookUrl: row.webhookUrl }),
  }
}

/** Viewer-facing component shape (the /status/summary snapshot). */
export function serializePublicComponent(component: PublicStatusComponent) {
  return {
    id: component.id,
    name: component.name,
    description: component.description,
    status: component.status,
    showUptime: component.showUptime,
  }
}

/** Viewer-facing incident shape — affected components already filtered to
 *  what the snapshot's actor can see (status.public.ts). */
export function serializePublicIncident(incident: PublicStatusIncident) {
  return {
    id: incident.id,
    kind: incident.kind,
    title: incident.title,
    status: incident.status,
    impact: incident.impact,
    scheduledStartAt: incident.scheduledStartAt?.toISOString() ?? null,
    scheduledEndAt: incident.scheduledEndAt?.toISOString() ?? null,
    startedAt: incident.startedAt.toISOString(),
    resolvedAt: incident.resolvedAt?.toISOString() ?? null,
    affectedComponents: incident.affectedComponents.map((c) => ({
      id: c.id,
      name: c.name,
      componentStatus: c.componentStatus,
    })),
    updates: incident.updates.map((u) => ({
      id: u.id,
      status: u.status,
      body: u.body,
      createdAt: u.createdAt.toISOString(),
    })),
  }
}

/** Admin (unfiltered) incident shape — full lifecycle detail for the
 *  incidents list/get/create/update-post endpoints. */
export function serializeIncidentDetails(incident: StatusIncidentWithDetails) {
  return {
    id: incident.id,
    kind: incident.kind,
    title: incident.title,
    status: incident.status,
    impact: incident.impact,
    impactOverride: incident.impactOverride,
    scheduledStartAt: incident.scheduledStartAt?.toISOString() ?? null,
    scheduledEndAt: incident.scheduledEndAt?.toISOString() ?? null,
    autoStart: incident.autoStart,
    autoComplete: incident.autoComplete,
    startedAt: incident.startedAt.toISOString(),
    resolvedAt: incident.resolvedAt?.toISOString() ?? null,
    backfilled: incident.backfilled,
    notifiedAt: incident.notifiedAt?.toISOString() ?? null,
    createdBy: incident.createdBy,
    createdAt: incident.createdAt.toISOString(),
    updatedAt: incident.updatedAt.toISOString(),
    affectedComponents: incident.affectedComponents.map((c) => ({
      componentId: c.componentId,
      componentStatus: c.componentStatus,
      name: c.name,
      segmentIds: c.segmentIds,
    })),
    updates: incident.updates.map((u) => ({
      id: u.id,
      status: u.status,
      body: u.body,
      createdBy: u.createdBy,
      notifiedAt: u.notifiedAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
    })),
  }
}
