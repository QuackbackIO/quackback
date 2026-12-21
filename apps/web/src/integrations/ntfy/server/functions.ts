/**
 * ntfy-specific server functions.
 * ntfy uses a topic URL + optional Bearer token (no OAuth).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'

/**
 * Save an ntfy topic URL (and optional access token) as the integration connection.
 * Sends a test notification to verify the channel is reachable.
 */
export const saveNtfyFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      url: z.string().url().startsWith('https://'),
      token: z.string().optional(),
    })
  )
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyNtfy } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyNtfy(data)
    await saveIntegration('ntfy', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true }
  })
