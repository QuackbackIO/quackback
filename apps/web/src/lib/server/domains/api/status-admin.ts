import type { z } from 'zod'
import type {
  StatusComponentId,
  StatusComponentGroupId,
  StatusIncidentId,
  StatusIncidentTemplateId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import { NotFoundError, ConflictError, ValidationError } from '@/lib/shared/errors'
import { statusDashboard } from '../status/status-dashboard'
import * as service from '../status'
import { apiWorkspaceId } from './identity'
import { validatedQuery } from './query'
import { parseTypeId } from './validation'
import { serviceActorFromApiAuth } from './service-actor'
import type { ApiAuthContext } from './auth'
import {
  uptimeQuery,
  type incidentPatch,
  type draftPatch,
  type resetHistory,
  type templateCreate,
  type templatePatch,
  type monitorOrder,
  type groupOrder,
  type groupCreate,
  type groupPatch,
} from './status-admin-contract'

const groupId = (id: string) => parseTypeId<StatusComponentGroupId>(id, 'status_group')
const templateId = (id: string) => parseTypeId<StatusIncidentTemplateId>(id, 'status_tmpl')
const incidentId = (id: string) => parseTypeId<StatusIncidentId>(id, 'status_incident')
const monitorId = (id: string) => parseTypeId<StatusComponentId>(id, 'status_component')
function group(row: Awaited<ReturnType<typeof service.createStatusComponentGroup>>) {
  const { id, name, shareIncident, collapsed, position, components } = row
  return { id, name, position, collapsed, shareIncident, monitorIds: components.map((c) => c.id) }
}

export async function monitorGroups() {
  return (await service.listStatusComponentGroupsWithComponents()).map(group)
}
export async function addGroup(input: z.infer<typeof groupCreate>) {
  return group(await service.createStatusComponentGroup(input))
}
export async function editGroup(id: string, input: z.infer<typeof groupPatch>) {
  await service.updateStatusComponentGroup(groupId(id), input)
  return { id }
}
export async function removeGroup(id: string) {
  await service.deleteStatusComponentGroup(groupId(id))
  return { id }
}
function validateOrder(ids: string[], available: string[]) {
  const valid = new Set(available)
  if (!ids.every((id) => valid.has(id)))
    throw new NotFoundError('NOT_FOUND', 'One of the specified records is unavailable.')
}
export async function orderGroups(input: z.infer<typeof groupOrder>) {
  const ids = input.groupIds.map(groupId)
  validateOrder(
    ids,
    (await monitorGroups()).map((g) => g.id)
  )
  await service.reorderStatusComponentGroups(ids)
  return { ids }
}

async function checkedMonitors(ids?: string[]) {
  if (!ids?.length) return ids?.map(monitorId)
  const [groups, others] = await Promise.all([
    monitorGroups(),
    service.listUngroupedStatusComponents(),
  ])
  validateOrder(ids, [...groups.flatMap((g) => g.monitorIds), ...others.map((o) => o.id)])
  return ids.map(monitorId)
}
export async function orderMonitors(input: z.infer<typeof monitorOrder>) {
  const ids = (await checkedMonitors(input.monitorIds))!
  await service.reorderStatusComponents(ids)
  return { ids }
}
export async function uptime(auth: ApiAuthContext, id: string, url: URL) {
  const { days } = validatedQuery(url, uptimeQuery)
  const [row] = await service.getUptimeSeries(
    serviceActorFromApiAuth(auth),
    [monitorId(id)],
    days,
    { admin: true }
  )
  if (!row) throw new NotFoundError('NOT_FOUND', 'Monitor not found.')
  return row
}
export const listTemplates = service.listStatusIncidentTemplates
export async function createTemplate(input: z.infer<typeof templateCreate>) {
  return service.createStatusIncidentTemplate({
    ...input,
    componentIds: await checkedMonitors(input.componentIds),
  })
}
export async function editTemplate(id: string, input: z.infer<typeof templatePatch>) {
  return service.updateStatusIncidentTemplate(templateId(id), {
    ...input,
    componentIds: await checkedMonitors(input.componentIds),
  })
}
export async function removeTemplate(id: string) {
  await service.deleteStatusIncidentTemplate(templateId(id))
  return { id }
}
const date = (v: string | null | undefined) => (v == null ? v : new Date(v))
function summary({
  id,
  title,
  kind,
  status,
  impact,
}: Pick<service.StatusIncidentWithDetails, 'id' | 'title' | 'kind' | 'status' | 'impact'>) {
  return { id, title, kind, status, impact }
}
export async function editIncident(id: string, input: z.infer<typeof incidentPatch>) {
  return summary(
    await service.updateIncident(incidentId(id), {
      ...input,
      scheduledStartAt: date(input.scheduledStartAt),
      scheduledEndAt: date(input.scheduledEndAt),
      affectedComponents: input.affectedComponents?.map((row) => ({
        ...row,
        componentId: monitorId(row.componentId),
      })),
    })
  )
}
export async function removeIncident(id: string) {
  await service.deleteIncident(incidentId(id))
  return { id }
}
export async function startWindow(id: string) {
  const value = incidentId(id)
  await service.startMaintenanceNow(value)
  return summary(await service.getStatusIncidentById(value))
}
export async function clearHistory(input: z.infer<typeof resetHistory>) {
  if (input.workspaceId !== (await apiWorkspaceId()))
    throw new ValidationError('VALIDATION_ERROR', 'The workspace ID does not match this server.')
  return service.clearStatusHistory()
}
export async function updateDraft(id: string, input: z.infer<typeof draftPatch>) {
  const result = await service.updateDowntimeDraft(
    parseTypeId<StatusMonitorDowntimeId>(id, 'status_downtime'),
    input
  )
  if (!result.ok) {
    if (result.code === 'NOT_FOUND') throw new NotFoundError('NOT_FOUND', result.message)
    throw new ConflictError(result.code, result.message)
  }
  return { id }
}
export async function overview(auth: ApiAuthContext) {
  const data = await statusDashboard(serviceActorFromApiAuth(auth))
  // Expose decision metadata only. Internal diagnostics can contain an
  // endpoint or alert recipient, neither belongs in a publisher's queue.
  return {
    enabled: data.enabled,
    topLevelStatus: data.topLevelStatus,
    monitors: data.monitors.map(({ id, name, status, state, since }) => ({
      id,
      name,
      status,
      state,
      since,
    })),
    decisions: data.decisions.map(
      ({ downtimeId, componentId, name, startedAt, postAt, postBlockedReason, recipients }) => ({
        downtimeId,
        componentId,
        name,
        startedAt,
        postAt,
        postBlockedReason,
        recipients,
      })
    ),
    activeIncidents: data.activeIncidents.map(summary),
    liveMaintenance: data.liveMaintenance.map(summary),
    upcomingMaintenance: data.upcomingMaintenance.map(summary),
    recentIncidents: data.recentIncidents,
    uptime30d: data.uptime30d,
    uptimeDays: data.uptimeDays,
  }
}
