/**
 * Freshdesk-specific server functions.
 * Freshdesk uses API key + subdomain (no OAuth).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'

/**
 * Save Freshdesk API key and subdomain.
 */
export const saveFreshdeskKeyFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      apiKey: z.string().min(1),
      subdomain: z
        .string()
        .min(1)
        .regex(/^[a-z0-9-]+$/),
    })
  )
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyFreshdesk } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyFreshdesk(data)
    await saveIntegration('freshdesk', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true }
  })
