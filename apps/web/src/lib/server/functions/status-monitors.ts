/**
 * Server functions for the admin Monitors screens: the list's health of every
 * checked monitor with the plan's monitor limits, and one monitor's page.
 * Read-only, and gated on status_page.manage like the rest of the monitor
 * settings. Writes go through the component functions in `status.ts`.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { isTypeId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { canChangePlan } from '@/lib/shared/billing/can-change-plan'
import { requireAuth } from './auth-helpers'

// Server-only helpers are imported inside each handler: anything this module
// reaches at module scope ships to the browser with its RPC stubs.

/** The lowest plan that includes checked monitors, by rank; null when none does. */
async function planWithMonitors(): Promise<string | null> {
  const [{ PLAN_DEFINITIONS }, { PLAN_NUMERIC_CAPS }] = await Promise.all([
    import('@/lib/server/domains/settings/cloud/cloud.types'),
    import('@/lib/shared/billing/plan-downgrade'),
  ])
  const plan = PLAN_DEFINITIONS.find((p) => PLAN_NUMERIC_CAPS[p.id].maxStatusMonitors !== 0)
  return plan?.name ?? null
}

/**
 * Every checked monitor's state, last check, open downtime and 24 hour
 * uptime, plus the plan's monitor limits. When the plan has no checked
 * monitors, `upgrade` names the plan that does and whether this person can
 * upgrade from here.
 */
export const listStatusMonitorHealthFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
  const { listMonitorHealth } = await import('@/lib/server/domains/status/status.monitor-health')
  const list = await listMonitorHealth()
  if (list.limits.maxMonitors !== 0) return { ...list, upgrade: null }
  const { getCloudConfig } = await import('@/lib/server/domains/settings/cloud/cloud.service')
  const canUpgrade = canChangePlan(await getCloudConfig(), auth.permissions)
  return { ...list, upgrade: { planName: await planWithMonitors(), canUpgrade } }
})

/** One checked monitor's page: uptime, the hourly response series and its downtimes. */
export const getStatusMonitorDetailFn = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().min(1).max(200) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    if (!isTypeId(data.id, 'status_component')) return null
    const { getMonitorDetail } = await import('@/lib/server/domains/status/status.monitor-health')
    return await getMonitorDetail(data.id)
  })
