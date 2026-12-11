/**
 * Server functions for the admin Incidents screens: the Not posted incidents
 * waiting for a decision, History, one monitor incident's page, the monitor
 * side of a posted incident's report and the menu badge. Read-only and gated
 * on status_page.publish, like the actions on these incidents (`status.ts`).
 * Check details beyond the status line need status_page.manage.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { isTypeId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'

// Server-only helpers are imported inside each handler: anything this module
// reaches at module scope ships to the browser with its RPC stubs.

const incidentAdmin = () => import('@/lib/server/domains/status/status.incident-admin')

/** Ongoing Not posted incidents, soonest to post first, and the 7 day Not posted count. */
export const listStatusNotPostedFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
  return (await incidentAdmin()).listOpenNotPosted()
})

/** The Incidents menu badge: ongoing Not posted incidents plus open posted ones. */
export const countStatusIncidentsBadgeFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
  return (await incidentAdmin()).countIncidentsNeedingAttention()
})

const historySchema = z.object({
  filter: z.enum(['all', 'posted', 'not_posted']).optional(),
  search: z.string().trim().max(200).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).optional(),
})

/** History: posted incidents and Not posted downtimes, newest first. */
export const listStatusIncidentHistoryFn = createServerFn({ method: 'GET' })
  .validator(historySchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const { listIncidentHistory } =
      await import('@/lib/server/domains/status/status.incident-history')
    return listIncidentHistory(data)
  })

const idSchema = z.object({ id: z.string().min(1).max(200) })

/** One monitor incident by its downtime id; null when it does not exist. */
export const getStatusDowntimeIncidentFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    if (!isTypeId(data.id, 'status_downtime')) return null
    return (await incidentAdmin()).getDowntimeIncident(data.id, {
      canManage: auth.permissions.includes(PERMISSIONS.STATUS_PAGE_MANAGE),
    })
  })

/** The monitor side of a posted incident's report, and who wrote its updates. */
export const getStatusIncidentReportFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    if (!isTypeId(data.id, 'status_incident')) return null
    const { findStatusIncidentById } = await import('@/lib/server/domains/status/status.service')
    const incident = await findStatusIncidentById(data.id)
    if (!incident) return null
    const { suggestedUpdates } = await import('@/lib/server/domains/status/status.update-words')
    const [context, suggested] = await Promise.all([
      (await incidentAdmin()).getIncidentReportContext(incident, {
        canManage: auth.permissions.includes(PERMISSIONS.STATUS_PAGE_MANAGE),
      }),
      suggestedUpdates(),
    ])
    // With the messages the page suggests for each status.
    return { ...context, suggestedUpdates: suggested }
  })
