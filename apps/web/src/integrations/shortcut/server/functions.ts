/**
 * Shortcut-specific server functions.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'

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

    // Validate the token by calling Shortcut's member-info endpoint
    const response = await fetch('https://api.app.shortcut.com/api/v3/member', {
      headers: {
        'Shortcut-Token': data.apiToken,
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      if (response.status === 401) {
        throw new ValidationError(
          'INVALID_API_TOKEN',
          'Invalid API token. Please check your Shortcut API token and try again.'
        )
      }
      throw withRefusalValues(
        new ValidationError(
          'CONNECTION_TEST_FAILED',
          `Failed to validate Shortcut token: HTTP ${response.status}`
        ),
        { status: response.status }
      )
    }

    const memberInfo = (await response.json()) as {
      workspace2?: { name: string; url_slug: string }
    }

    const workspaceName = memberInfo.workspace2?.name || 'Shortcut'
    const workspaceSlug = memberInfo.workspace2?.url_slug || ''

    await saveIntegration('shortcut', {
      principalId: auth.principal.id,
      accessToken: data.apiToken,
      config: { workspaceSlug, workspaceName },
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
