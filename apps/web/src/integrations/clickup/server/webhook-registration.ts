/**
 * ClickUp webhook registration.
 *
 * Uses ClickUp API to create/delete webhooks for task status sync.
 * ClickUp issues the signing secret in the create response; deliveries are
 * signed with it, so it is the secret to keep.
 */

import { providerFetch } from '@/lib/server/integrations/provider-fetch'

const CLICKUP_API = 'https://api.clickup.com/api/v2'

interface ClickUpWebhookResult {
  webhookId: string
  webhookSecret: string
}

/**
 * Register a webhook with ClickUp to receive task status update events.
 */
export async function registerClickUpWebhook(
  accessToken: string,
  teamId: string,
  callbackUrl: string
): Promise<ClickUpWebhookResult> {
  const response = await providerFetch(`${CLICKUP_API}/team/${teamId}/webhook`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      endpoint: callbackUrl,
      events: ['taskStatusUpdated'],
    }),
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`ClickUp API error ${response.status}: ${body}`)
  }

  const result = (await response.json()) as {
    id?: string
    webhook?: { id?: string; secret?: unknown }
  }
  const webhookId = result.id ?? result.webhook?.id
  if (!webhookId) {
    throw new Error('No webhook ID returned from ClickUp')
  }

  const webhookSecret = result.webhook?.secret
  if (typeof webhookSecret !== 'string' || !webhookSecret)
    throw new Error('No signing secret returned from ClickUp')
  return { webhookId, webhookSecret }
}

/**
 * Delete a webhook from ClickUp.
 */
export async function deleteClickUpWebhook(accessToken: string, webhookId: string): Promise<void> {
  const response = await providerFetch(`${CLICKUP_API}/webhook/${webhookId}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  })
  if (!response.ok && response.status !== 404)
    throw new Error(`ClickUp API error ${response.status}`)
}
