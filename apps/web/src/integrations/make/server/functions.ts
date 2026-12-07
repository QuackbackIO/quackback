/**
 * Make-specific server functions.
 * Make uses webhook URLs (no OAuth).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { safeFetch } from '@/lib/server/content/ssrf-guard'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'

/**
 * Save a Make webhook URL as the integration connection.
 */
export const saveMakeWebhookFn = createServerFn({ method: 'POST' })
  .validator(z.object({ webhookUrl: z.string().url().startsWith('https://') }))
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const hostname = new URL(data.webhookUrl).hostname
    if (!hostname.endsWith('.make.com') && !hostname.endsWith('.integromat.com')) {
      throw withRefusalValues(
        new ValidationError('INVALID_WEBHOOK_URL', 'Webhook URL must be a Make (make.com) URL'),
        { host: 'make.com' }
      )
    }

    // Test the webhook with a ping
    const testResponse = await safeFetch(data.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'test',
        timestamp: new Date().toISOString(),
        message: 'Quackback webhook test',
      }),
    })

    if (!testResponse.ok) {
      throw withRefusalValues(
        new ValidationError(
          'CONNECTION_TEST_FAILED',
          `Webhook test failed: HTTP ${testResponse.status}`
        ),
        { status: testResponse.status }
      )
    }

    await saveIntegration('make', {
      principalId: auth.principal.id,
      accessToken: data.webhookUrl,
      config: { webhookUrl: data.webhookUrl, channelId: data.webhookUrl, workspaceName: 'Make' },
    })

    return { success: true }
  })
