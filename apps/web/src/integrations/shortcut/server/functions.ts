/**
 * Shortcut-specific server functions.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'

export interface ShortcutProject {
  id: string
  name: string
}

export const saveShortcutTokenFn = createServerFn({ method: 'POST' })
  .validator(z.object({ apiToken: z.string().min(1) }))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyShortcut } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyShortcut(data)
    await saveIntegration('shortcut', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
  })

export const fetchShortcutProjectsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ShortcutProject[]> => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { db, integrations, eq } = await import('@/lib/server/db')
    const { getValidAccessToken } = await import('@/lib/server/integrations/token-refresh')
    const { listShortcutProjects } = await import('@/integrations/shortcut/server/projects')

    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.integrationType, 'shortcut'),
    })

    if (!integration?.secrets || integration.status !== 'active') {
      throw new ValidationError('INTEGRATION_NOT_CONNECTED', 'Shortcut not connected')
    }

    const secrets = { accessToken: await getValidAccessToken(integration.id) }
    return listShortcutProjects(secrets.accessToken)
  }
)
