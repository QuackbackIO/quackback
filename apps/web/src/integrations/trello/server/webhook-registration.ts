/**
 * Trello webhook registration for inbound status sync.
 *
 * A webhook watches one model (the configured board) and is owned by the
 * member token. Trello sends HEAD to the callback URL before creating it and
 * refuses the webhook unless that check returns 200.
 */
import { ValidationError } from '@/lib/shared/errors'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'

const TRELLO_API = 'https://api.trello.com/1'

export async function registerTrelloWebhook(
  apiKey: string,
  token: string,
  boardId: string,
  callbackUrl: string
): Promise<string> {
  const params = new URLSearchParams({
    key: apiKey,
    callbackURL: callbackUrl,
    idModel: boardId,
    description: 'Quackback status sync',
  })
  const response = await integrationFetch(
    `${TRELLO_API}/tokens/${encodeURIComponent(token)}/webhooks?${params}`,
    { method: 'POST', headers: { Accept: 'application/json' } }
  )

  if (!response.ok) {
    const text = await response.text()
    // Trello answers 400 naming the callback URL when its HEAD check fails. Other
    // refusals (including a duplicate) keep Trello's wording for the caller.
    if (
      response.status === 400 &&
      /\burl\b|callback/i.test(text) &&
      !/already exists/i.test(text)
    ) {
      throw new ValidationError(
        'TRELLO_WEBHOOK_UNREACHABLE',
        "Trello could not reach this workspace's address. Check that it is public and served over HTTPS."
      )
    }
    throw new Error(`Trello API error ${response.status}: ${text}`)
  }

  const result = (await response.json()) as { id?: unknown }
  if (typeof result.id !== 'string' || !result.id) {
    throw new Error('No webhook ID returned from Trello')
  }
  return result.id
}

/** Delete a webhook. One that is already gone counts as deleted. */
export async function deleteTrelloWebhook(
  apiKey: string,
  token: string,
  webhookId: string
): Promise<void> {
  const params = new URLSearchParams({ key: apiKey, token })
  const response = await integrationFetch(
    `${TRELLO_API}/webhooks/${encodeURIComponent(webhookId)}?${params}`,
    { method: 'DELETE' }
  )
  if (!response.ok && response.status !== 404) {
    throw new Error(`Trello API error ${response.status}`)
  }
}
