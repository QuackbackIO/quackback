/**
 * Stripe-specific server functions.
 * Stripe uses an API key (no OAuth) — admin pastes their restricted key.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'

/**
 * Save a Stripe API key as the integration connection.
 */
export const saveStripeKeyFn = createServerFn({ method: 'POST' })
  .validator(z.object({ apiKey: z.string().startsWith('rk_').or(z.string().startsWith('sk_')) }))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyStripe } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyStripe(data)
    await saveIntegration('stripe', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true }
  })
