/**
 * Freshdesk-specific server functions.
 * Freshdesk uses API key + subdomain (no OAuth).
 */
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'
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

    // Verify the credentials work
    const response = await fetch(
      `https://${data.subdomain}.freshdesk.com/api/v2/settings/helpdesk`,
      {
        headers: { Authorization: `Basic ${btoa(`${data.apiKey}:X`)}` },
      }
    )

    if (!response.ok) {
      throw withRefusalValues(
        new ValidationError(
          'CONNECTION_TEST_FAILED',
          `Invalid Freshdesk credentials: HTTP ${response.status}`
        ),
        { status: response.status }
      )
    }

    const helpdesk = (await response.json()) as { name?: string }

    await saveIntegration('freshdesk', {
      principalId: auth.principal.id,
      accessToken: data.apiKey,
      config: {
        subdomain: data.subdomain,
        workspaceName: helpdesk.name || `${data.subdomain}.freshdesk.com`,
      },
    })

    return { success: true }
  })
