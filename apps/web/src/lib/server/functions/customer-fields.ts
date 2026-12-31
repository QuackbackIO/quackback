import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { integrationIdSchema } from '@quackback/ids/zod'
import { customerFieldPermissions, customerFieldInput } from '@/lib/shared/customer-fields'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'

export const changeCustomerFieldsFn = createServerFn({ method: 'POST' })
  .validator(z.object({ integrationId: integrationIdSchema, input: customerFieldInput.optional() }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    // A connection alone does not authorize writes to people or companies.
    const canMap = customerFieldPermissions.every((p) => auth.permissions.includes(p))
    if (!canMap) return { ok: false, reason: 'permission' } as const
    const { configureCustomerFields, queueCustomerFields } =
      await import('@/lib/server/integrations/sync/customer-fields')
    if (!data.input) return queueCustomerFields(data.integrationId)
    const result = await configureCustomerFields(data.integrationId, data.input)
    if (result.ok) {
      const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
      await recordAdminChange(auth, {
        event: 'integration.updated',
        target: { type: 'integration', id: data.integrationId },
        metadata: { changed: ['config'], configKeys: ['fieldSync'] },
      })
    }
    return result
  })
