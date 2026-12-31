/**
 * Make-specific server functions.
 * Make uses webhook URLs (no OAuth).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'

/**
 * Save a Make webhook URL as the integration connection.
 */
export const saveMakeWebhookFn = createServerFn({ method: 'POST' })
  .validator(z.object({ webhookUrl: z.string().url().startsWith('https://') }))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyWebhook } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyWebhook('make', data)
    await saveIntegration('make', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true }
  })
