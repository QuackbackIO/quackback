import { db, integrations, and, eq, sql } from '@/lib/server/db'
import { dueWithin, registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { customerFieldsDueAt, queueCustomerFields } from './sync/customer-fields'

const queue = 'customer-field-sync'

async function schedules() {
  const rows = await db
    .select({
      id: integrations.id,
      status: integrations.status,
      config: integrations.config,
      integrationType: integrations.integrationType,
    })
    .from(integrations)
    .where(and(eq(integrations.status, 'active'), sql`${integrations.config} ? 'fieldSync'`))
  return rows.flatMap((row) => {
    const due = customerFieldsDueAt(row)
    return due === null ? [] : [{ id: row.id, due }]
  })
}

registerWorkspaceDeadline(queue, async () => {
  const rows = await schedules()
  return rows.length ? new Date(Math.min(...rows.map((r) => r.due))) : null
})
export const isCustomerSyncDue = () => dueWithin(queue, 60_000)
export async function queueDueCustomers() {
  for (const { id, due } of await schedules()) {
    if (due <= Date.now()) await queueCustomerFields(id, true)
  }
}
