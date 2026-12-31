/**
 * Zapier-specific server functions.
 * Zapier uses webhook URLs (no OAuth) - the user pastes a webhook URL.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'

/**
 * Save a Zapier webhook URL as the integration connection.
 */
export const saveZapierWebhookFn = createServerFn({ method: 'POST' })
  .validator(z.object({ webhookUrl: z.string().url().startsWith('https://') }))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyWebhook } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyWebhook('zapier', data)
    await saveIntegration('zapier', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true }
  })
