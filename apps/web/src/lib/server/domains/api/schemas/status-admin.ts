import { resource } from './resource'
import {
  groupCreate,
  groupPatch,
  groupOrder,
  monitorOrder,
  uptimeQuery,
  templateCreate,
  templatePatch,
  incidentPatch,
  draftPatch,
  resetHistory,
} from '../status-admin-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const n = z.number().int().nonnegative(),
  str = z.string(),
  time = str.nullable()
const one = z.object({ id }),
  many = z.object({ ids: z.array(id) })
const incident = z.object({ id, kind: str, title: str, status: str, impact: str })
const group = z.object({
  id,
  name: str,
  collapsed: z.boolean(),
  position: n,
  shareIncident: z.boolean(),
  monitorIds: z.array(id),
})
const template = z.object({
  id,
  name: str,
  title: str,
  body: str,
  impact: str,
  componentIds: z.array(id),
  usageCount: n,
})
const metric = z.number().nullable()
const ranges = z.object({ h24: metric, d7: metric, d30: metric, d90: metric })
const day = z.object({ date: str, uptimePct: metric })
const series = z.object({
  componentId: id,
  uptime: ranges,
  measuredMs: ranges,
  days: z.array(day.extend({ worstStatus: str, incidents: n })),
})
const dashboard = z.object({
  enabled: z.boolean(),
  topLevelStatus: str,
  monitors: z.array(z.object({ id, name: str, status: str, state: str, since: time })),
  decisions: z.array(
    z.object({
      downtimeId: id,
      componentId: id,
      name: str,
      startedAt: str,
      postAt: time,
      postBlockedReason: str.nullable(),
      recipients: n,
    })
  ),
  activeIncidents: z.array(incident),
  liveMaintenance: z.array(incident),
  upcomingMaintenance: z.array(incident),
  recentIncidents: z.array(z.object({ id, title: str, startedAt: str, resolvedAt: time })),
  uptime30d: metric,
  uptimeDays: z.array(day),
})

resource('/status/overview', 'Status', {
  get: { summary: 'Read the on-call queue and thirty-day uptime', data: dashboard },
})
resource('/status/groups', 'Status', {
  get: { summary: 'Show service groups in display order', data: z.array(group) },
  post: {
    summary: 'Group related services on the status page',
    body: groupCreate,
    created: true,
    data: group,
  },
})
resource('/status/groups/{monitorGroupId}', 'Status', {
  patch: { summary: 'Change a service group or its incident policy', body: groupPatch, data: one },
  delete: { summary: 'Remove a group and ungroup its services', data: one },
})
resource('/status/groups/order', 'Status', {
  put: { summary: 'Set the service group display order', body: groupOrder, data: many },
})
resource('/status/monitors/order', 'Status', {
  put: { summary: 'Set the monitor display order', body: monitorOrder, data: many },
})
resource('/status/monitors/{monitorId}/uptime', 'Status', {
  get: {
    summary: 'Read daily and rolling uptime over a selected window',
    query: uptimeQuery,
    data: series,
  },
})
resource('/status/templates', 'Status', {
  get: { summary: 'List incident templates and usage counts', data: z.array(template) },
  post: {
    summary: 'Save a reusable status update',
    body: templateCreate,
    created: true,
    data: template,
  },
})
resource('/status/templates/{incidentTemplateId}', 'Status', {
  patch: { summary: 'Update an incident template', body: templatePatch, data: template },
  delete: { summary: 'Delete an incident template', data: one },
})
resource('/status/incidents/{incidentId}', 'Status', {
  patch: {
    summary: 'Edit the incident details or maintenance schedule',
    description: 'Use incidents update to post a new message or change incident status.',
    body: incidentPatch,
    data: incident,
  },
  delete: { summary: 'Remove an incident from the status page', data: one },
})
resource('/status/incidents/{incidentId}/start', 'Status', {
  post: { summary: 'Start a scheduled maintenance incident now', data: incident },
})
resource('/status/downtimes/{downtimeId}/draft', 'Status', {
  patch: {
    summary: 'Edit the draft without changing its posting time',
    body: draftPatch,
    data: one,
  },
})
resource('/status/history/clear', 'Status', {
  post: {
    summary: 'Permanently clear resolved incidents and historical uptime events',
    description:
      'Requires write:feedback, write:settings, status_page.manage and the current workspace ID. This leaves open incidents and events still driving a non-operational status intact.',
    body: resetHistory,
    data: z.object({ incidents: n, events: n }),
  },
})
