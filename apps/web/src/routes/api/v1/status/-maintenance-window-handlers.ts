/**
 * The REST surface of maintenance windows: list, read, create, edit (pause
 * and resume included) and delete. Each needs status_page.publish, like the
 * admin's Maintenance page. A window with posting on is announced to
 * subscribers once, when it is first saved that way.
 */
import { z } from 'zod'
import type { StatusComponentId, StatusMaintenanceWindowId } from '@quackback/ids'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  badRequestResponse,
  createdResponse,
  handleDomainError,
  noContentResponse,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { Int4Schema } from '@/lib/shared/schemas/taxonomy'
import type { MaintenanceWindowView } from '@/lib/server/domains/status'

const iso = (value: Date | null) => value?.toISOString() ?? null

export function serializeMaintenanceWindow(w: MaintenanceWindowView) {
  return {
    id: w.id,
    title: w.title,
    message: w.message,
    monitorIds: w.monitors.map((m) => m.id),
    postOnStatusPage: w.postOnStatusPage,
    startsOn: w.startsOn,
    startTime: w.startTime,
    timezone: w.timezone,
    durationMinutes: w.durationMinutes,
    repeat: w.repeat,
    repeatDays: w.repeatDays,
    paused: w.pausedAt !== null,
    state: w.state,
    nextStartAt: iso(w.occurrenceStartAt),
    nextEndAt: iso(w.occurrenceEndAt),
    lastEndedAt: iso(w.lastEndedAt),
    incidentId: w.incidentId,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  }
}

const fields = {
  title: z.string(),
  message: z.string().max(5000),
  monitorIds: z.array(z.string()).max(200),
  postOnStatusPage: z.boolean(),
  startsOn: z.string(),
  startTime: z.string(),
  timezone: z.string(),
  durationMinutes: Int4Schema,
  repeat: z.enum(['none', 'daily', 'weekly', 'monthly']),
  repeatDays: z.array(z.number().int()).max(7),
}

const createSchema = z.object({
  ...fields,
  message: fields.message.default(''),
  postOnStatusPage: fields.postOnStatusPage.default(true),
  timezone: fields.timezone.default('UTC'),
  repeat: fields.repeat.default('none'),
  repeatDays: fields.repeatDays.default([]),
})

const patchSchema = z.object({ ...fields, paused: z.boolean() }).partial()

async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  const parsed = schema.safeParse((await readJsonBody(request)) ?? {})
  if (!parsed.success) {
    return badRequestResponse('Invalid request body', {
      errors: parsed.error.flatten().fieldErrors,
    })
  }
  return parsed.data
}

function windowId(id: string): StatusMaintenanceWindowId {
  return parseTypeId<StatusMaintenanceWindowId>(id, 'status_window', 'maintenance window ID')
}

function monitorIds(ids: string[]): StatusComponentId[] {
  return ids.map((id) => parseTypeId<StatusComponentId>(id, 'status_component', 'monitor ID'))
}

/** GET /api/v1/status/maintenance-windows */
export async function listMaintenanceWindowsHandler(request: Request) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const { listMaintenanceWindows } = await import('@/lib/server/domains/status')
    const { windows } = await listMaintenanceWindows()
    return successResponse(windows.map(serializeMaintenanceWindow))
  } catch (error) {
    return handleDomainError(error)
  }
}

/** POST /api/v1/status/maintenance-windows */
export async function createMaintenanceWindowHandler(request: Request) {
  try {
    const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const body = await parseBody(request, createSchema)
    if (body instanceof Response) return body
    const { createMaintenanceWindow } = await import('@/lib/server/domains/status')
    const { monitorIds: ids, ...rest } = body
    const created = await createMaintenanceWindow(
      { ...rest, componentIds: monitorIds(ids) },
      { principalId: auth.principalId }
    )
    return createdResponse(serializeMaintenanceWindow(created))
  } catch (error) {
    return handleDomainError(error)
  }
}

/** GET /api/v1/status/maintenance-windows/:windowId */
export async function getMaintenanceWindowHandler(request: Request, id: string) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const { getMaintenanceWindow } = await import('@/lib/server/domains/status')
    return successResponse(serializeMaintenanceWindow(await getMaintenanceWindow(windowId(id))))
  } catch (error) {
    return handleDomainError(error)
  }
}

/** PATCH /api/v1/status/maintenance-windows/:windowId */
export async function updateMaintenanceWindowHandler(request: Request, id: string) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const target = windowId(id)
    const body = await parseBody(request, patchSchema)
    if (body instanceof Response) return body
    const status = await import('@/lib/server/domains/status')
    const { paused, monitorIds: ids, ...rest } = body
    let view = await status.getMaintenanceWindow(target)
    if (Object.keys(rest).length > 0 || ids) {
      view = await status.updateMaintenanceWindow(target, {
        ...rest,
        ...(ids ? { componentIds: monitorIds(ids) } : {}),
      })
    }
    if (paused !== undefined && paused !== (view.pausedAt !== null)) {
      view = await status.setMaintenanceWindowPaused(target, paused)
    }
    return successResponse(serializeMaintenanceWindow(view))
  } catch (error) {
    return handleDomainError(error)
  }
}

/** DELETE /api/v1/status/maintenance-windows/:windowId */
export async function deleteMaintenanceWindowHandler(request: Request, id: string) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const { deleteMaintenanceWindow } = await import('@/lib/server/domains/status')
    await deleteMaintenanceWindow(windowId(id))
    return noContentResponse()
  } catch (error) {
    return handleDomainError(error)
  }
}
