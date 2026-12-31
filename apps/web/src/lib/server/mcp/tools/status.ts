/**
 * Status page tools: monitors and their incidents, for the team. Each is gated
 * like its REST route: reading needs `read:feedback` and status_page.publish
 * or status_page.manage; acting on an incident or scheduling maintenance
 * needs `write:feedback` and status_page.publish. A refusal (already posted, dismissed, recovered, a time
 * out of range) comes back as an error naming why.
 */
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { StatusComponentId, StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import type { McpAuthContext } from '../types'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import type { DowntimeActionResult, GuardedPostResult } from '@/lib/server/domains/status'
import {
  registerTool,
  jsonResult,
  compactJsonResult,
  heldPermissions,
  READ_ONLY,
  WRITE,
} from './helpers'

const STATUS_READ: readonly PermissionKey[] = [
  PERMISSIONS.STATUS_PAGE_PUBLISH,
  PERMISSIONS.STATUS_PAGE_MANAGE,
]

/** Either status permission reads; a refusal names publish. */
function anyStatusRead(_args: unknown, caller: McpAuthContext): readonly PermissionKey[] {
  const held = heldPermissions(caller)
  return [STATUS_READ.find((p) => held.has(p)) ?? PERMISSIONS.STATUS_PAGE_PUBLISH]
}

const iso = (value: Date | null | undefined) => value?.toISOString() ?? null

const downtimeId = (id: string) =>
  parseTypeId<StatusMonitorDowntimeId>(id, 'status_downtime', 'downtime_id')

/** A Post, Snooze or Not an outage answer: the outcome, or an error naming the refusal. */
function actionResult(result: GuardedPostResult | DowntimeActionResult) {
  if (!result.ok) {
    if (result.code === 'NOT_FOUND') throw new NotFoundError(result.code, result.message)
    if (result.code === 'INVALID_TIME') throw new ValidationError(result.code, result.message)
    if (result.code === 'BLOCKED' || result.code === 'HELD') {
      throw new ConflictError(result.code, `${result.message} Reason: ${result.reason}`)
    }
    throw new ConflictError(result.code, result.message)
  }
  return jsonResult({ ok: true, ...('incidentId' in result ? result : {}) })
}

export function registerStatusTools(server: McpServer, auth: McpAuthContext) {
  registerTool(server, auth, {
    name: 'list_monitors',
    title: 'List monitors',
    permissions: anyStatusRead,
    description: `List the status page's monitors with their state now: up, down, paused or pending (no checks yet), uptime over 24 hours, and the open downtime when one is down (its id is the downtime_id the incident tools take). Hidden monitors are included. Manual monitors have no checks, so no state. Takes no arguments.`,
    schema: {},
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: async () => {
      const status = await import('@/lib/server/domains/status')
      const { listMonitorHealth } =
        await import('@/lib/server/domains/status/status.monitor-health')
      const [groups, ungrouped, health] = await Promise.all([
        status.listStatusComponentGroupsWithComponents(),
        status.listUngroupedStatusComponents(),
        listMonitorHealth(),
      ])
      const byId = new Map(health.monitors.map((h) => [h.componentId as string, h]))
      const groupName = new Map(groups.map((g) => [g.id as string, g.name]))
      const monitors = [...groups.flatMap((g) => g.components), ...ungrouped].map((c) => {
        const h = byId.get(c.id)
        return {
          id: c.id,
          name: c.name,
          group: c.groupId ? (groupName.get(c.groupId) ?? null) : null,
          checkType: c.checkType,
          visibility: c.visibility,
          publicStatus: c.status,
          state: h?.state ?? null,
          since: h?.since ?? null,
          uptime24h: h?.uptime24h ?? null,
          openDowntime: h?.openDowntime ?? null,
        }
      })
      return compactJsonResult({ monitors })
    },
  })

  registerTool<{ monitor_id: string }>(server, auth, {
    name: 'get_monitor',
    title: 'Get a monitor',
    permissions: anyStatusRead,
    description: `Get one monitor: its settings, its state now, uptime over 1, 7 and 30 days, and its downtimes in the last 30 days, newest first. A manual monitor has settings only.
Example: {"monitor_id":"status_component_01h455vb4pex5vsknk084sn02q"}`,
    schema: { monitor_id: z.string().min(1).describe('Monitor TypeID (status_component_...)') },
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: async ({ monitor_id }) => {
      const { findStatusComponentRow } = await import('@/lib/server/domains/status')
      const { getMonitorDetail } = await import('@/lib/server/domains/status/status.monitor-health')
      const id = parseTypeId<StatusComponentId>(monitor_id, 'status_component', 'monitor_id')
      const row = await findStatusComponentRow(id)
      if (!row) throw new NotFoundError('NOT_FOUND', 'No monitor with that id')
      const detail = await getMonitorDetail(id)
      return jsonResult({
        monitor: {
          id: row.id,
          name: row.name,
          groupId: row.groupId,
          checkType: row.checkType,
          visibility: row.visibility,
          publicName: row.publicName,
          publicStatus: row.status,
          paused: Boolean(row.pausedAt),
          intervalSeconds: row.intervalSeconds,
          publishMode: row.publishMode,
          downStatus: row.downStatus,
          escalationMinutes: row.escalationMinutes,
        },
        state: detail?.health.state ?? null,
        since: detail?.health.since ?? null,
        lastCheckedAt: detail?.health.lastCheckedAt ?? null,
        openDowntime: detail?.health.openDowntime ?? null,
        uptime: detail?.uptime ?? null,
        avgLatency24h: detail?.avgLatency24h ?? null,
        downtimes: detail?.downtimes ?? [],
      })
    },
  })

  registerTool<{ view: 'open' | 'not_posted' | 'history'; cursor?: string; limit?: number }>(
    server,
    auth,
    {
      name: 'list_status_incidents',
      title: 'List status incidents',
      permissions: anyStatusRead,
      description: `List status page incidents. view "not_posted": monitors' outages waiting to be posted, soonest to post first, each with its downtime id and when it posts by itself (postAt). view "open": posted incidents not yet resolved. view "history": everything that happened, newest first: posted incidents, and outages that were never posted (recovered, dismissed or still waiting); pass nextCursor back as cursor for more.
Examples: {"view":"not_posted"}; {"view":"open"}; {"view":"history","limit":10}`,
      schema: {
        view: z.enum(['open', 'not_posted', 'history']),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: READ_ONLY,
      scope: 'read:feedback',
      teamOnly: true,
      handler: async ({ view, cursor, limit }) => {
        if (view === 'not_posted') {
          const { listOpenNotPosted } =
            await import('@/lib/server/domains/status/status.incident-admin')
          const { items } = await listOpenNotPosted()
          return compactJsonResult({
            incidents: items.map((d) => ({
              id: d.id,
              downtimeId: d.id,
              monitorId: d.componentId,
              monitorName: d.monitorName,
              publicName: d.publicName,
              startedAt: d.startedAt,
              rootCause: d.rootCause,
              postAt: d.postAt,
              postBlockedReason: d.postBlockedReason,
              snoozedUntil: d.snoozedUntil,
              publishMode: d.publishMode,
              subscriberCount: d.subscriberCount,
            })),
          })
        }
        if (view === 'history') {
          const { listIncidentHistory } =
            await import('@/lib/server/domains/status/status.incident-history')
          const page = await listIncidentHistory({ cursor, limit: limit ?? 20 })
          return compactJsonResult({
            incidents: page.items.map((item) =>
              item.type === 'incident'
                ? {
                    id: item.incident.id,
                    posted: true,
                    title: item.incident.title,
                    status: item.incident.status,
                    impact: item.incident.impact,
                    startedAt: item.incident.startedAt,
                    resolvedAt: item.incident.resolvedAt,
                  }
                : {
                    id: item.downtime.id,
                    posted: false,
                    downtimeId: item.downtime.id,
                    monitorName: item.downtime.monitorName,
                    state: item.downtime.state,
                    startedAt: item.downtime.startedAt,
                    endedAt: item.downtime.endedAt,
                    endReason: item.downtime.endReason,
                  }
            ),
            nextCursor: page.nextCursor,
            hasMore: page.hasMore,
          })
        }
        const { listStatusIncidents } = await import('@/lib/server/domains/status')
        const page = await listStatusIncidents({ kind: 'incident', state: 'active', limit: 50 })
        return compactJsonResult({
          incidents: page.items.map((i) => ({
            id: i.id,
            title: i.title,
            status: i.status,
            impact: i.impact,
            startedAt: iso(i.startedAt),
            monitors: i.affectedComponents.map((c) => ({ id: c.componentId, name: c.name })),
            latestUpdate: i.updates.at(-1)?.body ?? null,
          })),
        })
      },
    }
  )

  registerTool<{ downtime_id: string; notify_subscribers?: boolean }>(server, auth, {
    name: 'post_status_incident',
    title: 'Post a Not posted incident',
    permissions: [PERMISSIONS.STATUS_PAGE_PUBLISH],
    description: `Post a monitor's Not posted incident on the status page, with its drafted title and message, dated from when the monitor went down. It posts the way an automatic post does, through the unattended post guard: the monitor must have been up once since it was set up, the locations that confirmed the outage must be trusted, and a fresh check run now must still fail. A post the guard holds back is refused with code BLOCKED and the reason (for example never_up, check_passed, source_unavailable, or scheduled while a person's Snooze or the minimum hold runs); nothing is posted or emailed then, but the request stands: unless the reason holds until a person acts (such as never_up), it is tried again each minute and posts by itself once the checks pass. A person can always post it from the admin. Subscribers are emailed unless notify_subscribers is false, within the daily automatic email cap. Refused once posted or dismissed, and once the monitor recovered. Find downtime ids with list_status_incidents view "not_posted".
Example: {"downtime_id":"status_downtime_01h455vb4pex5vsknk084sn02q"}`,
    schema: {
      downtime_id: z.string().min(1).describe('Downtime TypeID (status_downtime_...)'),
      notify_subscribers: z.boolean().optional(),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async ({ downtime_id, notify_subscribers }) => {
      const { postDowntimeGuarded } = await import('@/lib/server/domains/status')
      return actionResult(
        await postDowntimeGuarded(downtimeId(downtime_id), {
          notifySubscribers: notify_subscribers,
        })
      )
    },
  })

  registerTool<{ downtime_id: string; until: string }>(server, auth, {
    name: 'snooze_status_incident',
    title: 'Snooze a Not posted incident',
    permissions: [PERMISSIONS.STATUS_PAGE_PUBLISH],
    description: `Snooze a monitor's Not posted incident until a time (ISO 8601, within 7 days): it posts then if the monitor is still down. Refused once posted, dismissed or recovered, and with HELD (and its reason, such as never_up) for one that does not post by itself, which only a person can post.
Example: {"downtime_id":"status_downtime_01h455vb4pex5vsknk084sn02q","until":"2026-12-02T10:15:00Z"}`,
    schema: {
      downtime_id: z.string().min(1).describe('Downtime TypeID (status_downtime_...)'),
      until: z.iso.datetime({ offset: true }),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async ({ downtime_id, until }) => {
      const { snoozeDowntime } = await import('@/lib/server/domains/status')
      return actionResult(
        await snoozeDowntime(downtimeId(downtime_id), auth.principalId, new Date(until))
      )
    },
  })

  registerTool<{ downtime_id: string }>(server, auth, {
    name: 'dismiss_status_incident',
    title: 'Mark not an outage',
    permissions: [PERMISSIONS.STATUS_PAGE_PUBLISH],
    description: `Mark a monitor's Not posted incident as not an outage: it never posts. Refused once posted.
Example: {"downtime_id":"status_downtime_01h455vb4pex5vsknk084sn02q"}`,
    schema: { downtime_id: z.string().min(1).describe('Downtime TypeID (status_downtime_...)') },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async ({ downtime_id }) => {
      const { dismissDowntime } = await import('@/lib/server/domains/status')
      return actionResult(await dismissDowntime(downtimeId(downtime_id), auth.principalId))
    },
  })

  registerTool<{
    incident_id: string
    status: 'investigating' | 'identified' | 'monitoring' | 'resolved'
    body: string
    notify_subscribers?: boolean
  }>(server, auth, {
    name: 'add_status_incident_update',
    title: 'Add an incident update',
    permissions: [PERMISSIONS.STATUS_PAGE_PUBLISH],
    description: `Post an update on a posted status page incident, with its new status. "resolved" resolves it. notify_subscribers emails the incident's subscribers; left out, only a resolving update of an emailed incident is emailed.
Example: {"incident_id":"status_incident_01h455vb4pex5vsknk084sn02q","status":"monitoring","body":"A fix is out. We are watching it."}`,
    schema: {
      incident_id: z.string().min(1).describe('Incident TypeID (status_incident_...)'),
      status: z.enum(['investigating', 'identified', 'monitoring', 'resolved']),
      body: z.string().trim().min(1).max(5000),
      notify_subscribers: z.boolean().optional(),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async ({ incident_id, status, body, notify_subscribers }) => {
      const { postIncidentUpdate } = await import('@/lib/server/domains/status')
      const incident = await postIncidentUpdate(
        parseTypeId<StatusIncidentId>(incident_id, 'status_incident', 'incident_id'),
        { status, body, notifySubscribers: notify_subscribers },
        { principalId: auth.principalId }
      )
      return jsonResult({
        id: incident.id,
        status: incident.status,
        updates: incident.updates.length,
      })
    },
  })

  registerTool<{
    title: string
    message?: string
    monitor_ids: string[]
    post_on_status_page?: boolean
    starts_on: string
    start_time: string
    timezone?: string
    duration_minutes: number
    repeat?: 'none' | 'daily' | 'weekly' | 'monthly'
    repeat_days?: number[]
  }>(server, auth, {
    name: 'create_maintenance_window',
    title: 'Schedule maintenance',
    permissions: [PERMISSIONS.STATUS_PAGE_PUBLISH],
    description: `Schedule a maintenance window: while it runs, its monitors' checks and alerts are held. It starts on starts_on (YYYY-MM-DD) at start_time (HH:MM) in timezone (IANA, default UTC) and lasts duration_minutes. repeat is none (default), daily, weekly (repeat_days: 0 Sunday to 6 Saturday) or monthly. With post_on_status_page (default true) it is announced on the status page with message, and subscribers are told once. Find monitor ids with list_monitors. Refused when it ends in the past.
Example: {"title":"Database upgrade","message":"Writes pause for a few minutes.","monitor_ids":["status_component_01h455vb4pex5vsknk084sn02q"],"starts_on":"2026-12-05","start_time":"02:00","timezone":"Europe/London","duration_minutes":30}`,
    schema: {
      title: z.string().min(1).max(200),
      message: z.string().max(5000).optional(),
      monitor_ids: z
        .array(z.string().min(1))
        .max(200)
        .describe('Monitor TypeIDs (status_component_...)'),
      post_on_status_page: z.boolean().optional(),
      starts_on: z.string().describe('First day, YYYY-MM-DD'),
      start_time: z.string().describe('Start time, HH:MM, 24-hour'),
      timezone: z.string().optional().describe('IANA time zone; default UTC'),
      duration_minutes: z.number().int().min(1),
      repeat: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
      repeat_days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const componentIds = args.monitor_ids.map((id) =>
        parseTypeId<StatusComponentId>(id, 'status_component', 'monitor_ids')
      )
      const { createMaintenanceWindow } = await import('@/lib/server/domains/status')
      const window = await createMaintenanceWindow(
        {
          title: args.title,
          message: args.message ?? '',
          componentIds,
          postOnStatusPage: args.post_on_status_page ?? true,
          startsOn: args.starts_on,
          startTime: args.start_time,
          timezone: args.timezone ?? 'UTC',
          durationMinutes: args.duration_minutes,
          repeat: args.repeat ?? 'none',
          repeatDays: args.repeat_days ?? [],
        },
        { principalId: auth.principalId }
      )
      return jsonResult({
        id: window.id,
        title: window.title,
        monitorIds: window.componentIds,
        postOnStatusPage: window.postOnStatusPage,
        repeat: window.repeat,
        state: window.state,
        nextStartAt: iso(window.occurrenceStartAt),
        nextEndAt: iso(window.occurrenceEndAt),
        incidentId: window.incidentId,
      })
    },
  })
}
