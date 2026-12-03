/**
 * Server functions for the admin Maintenance page: the window list, one
 * window, and create, edit, pause and delete. Gated on status_page.publish,
 * like scheduling maintenance as an incident.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { isTypeId, type StatusComponentId, type StatusMaintenanceWindowId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'
import { requireAuth } from './auth-helpers'

// Server-only helpers are imported inside each handler: anything this module
// reaches at module scope ships to the browser with its RPC stubs.

const windows = () => import('@/lib/server/domains/status/status.maintenance-windows')

const windowFields = z.object({
  title: z.string().max(200),
  message: z.string().max(5000),
  componentIds: z.array(z.string().min(1).max(200)).max(200),
  postOnStatusPage: z.boolean(),
  startsOn: z.string().max(10),
  startTime: z.string().max(5),
  timezone: z.string().max(100),
  durationMinutes: z.number().int(),
  repeat: z.enum(['none', 'daily', 'weekly', 'monthly']),
  repeatDays: z.array(z.number().int()).max(7),
})

function monitorIds(ids: string[]): StatusComponentId[] {
  if (ids.some((id) => !isTypeId(id, 'status_component'))) {
    throw new ValidationError('VALIDATION_ERROR', 'A monitor id is not valid')
  }
  return ids as StatusComponentId[]
}

function windowId(id: string): StatusMaintenanceWindowId {
  if (!isTypeId(id, 'status_window')) {
    throw new ValidationError('VALIDATION_ERROR', 'The maintenance window id is not valid')
  }
  return id
}

const idSchema = z.object({ id: z.string().min(1).max(200) })

/** Every window, and the maintenance incidents no window owns that are not over. */
export const listStatusMaintenanceWindowsFn = createServerFn({ method: 'GET' }).handler(
  async () => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return (await windows()).listMaintenanceWindows()
  }
)

/** One window; null when it does not exist. */
export const getStatusMaintenanceWindowFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    if (!isTypeId(data.id, 'status_window')) return null
    const { getMaintenanceWindow } = await windows()
    return getMaintenanceWindow(data.id).catch((err: unknown) => {
      if ((err as { code?: string }).code === 'STATUS_WINDOW_NOT_FOUND') return null
      throw err
    })
  })

export const createStatusMaintenanceWindowFn = createServerFn({ method: 'POST' })
  .validator(windowFields)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return (await windows()).createMaintenanceWindow(
      { ...data, componentIds: monitorIds(data.componentIds) },
      { principalId: auth.principal.id }
    )
  })

export const updateStatusMaintenanceWindowFn = createServerFn({ method: 'POST' })
  .validator(windowFields.extend({ id: z.string().min(1).max(200) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const { id, ...fields } = data
    return (await windows()).updateMaintenanceWindow(windowId(id), {
      ...fields,
      componentIds: monitorIds(fields.componentIds),
    })
  })

export const setStatusMaintenanceWindowPausedFn = createServerFn({ method: 'POST' })
  .validator(idSchema.extend({ paused: z.boolean() }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return (await windows()).setMaintenanceWindowPaused(windowId(data.id), data.paused)
  })

export const deleteStatusMaintenanceWindowFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    await (await windows()).deleteMaintenanceWindow(windowId(data.id))
    return { id: data.id }
  })
