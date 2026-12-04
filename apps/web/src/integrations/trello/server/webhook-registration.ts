/**
 * Trello webhook registration for inbound status sync.
 *
 * A webhook watches one model (the configured board) and is owned by the
 * member token. Trello sends HEAD to the callback URL before creating it and
 * refuses the webhook unless that check returns 200.
 */
import { ValidationError } from '@/lib/shared/errors'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { logger } from '@/lib/server/logger'

const TRELLO_API = 'https://api.trello.com/1'

const log = logger.child({ component: 'trello-webhook-registration' })

/** The token's webhook on this board at this callback URL, if Trello lists one. */
async function findTrelloWebhook(
  apiKey: string,
  token: string,
  boardId: string,
  callbackUrl: string
): Promise<string | null> {
  const params = new URLSearchParams({ key: apiKey, token })
  const response = await integrationFetch(
    `${TRELLO_API}/tokens/${encodeURIComponent(token)}/webhooks?${params}`,
    { headers: { Accept: 'application/json' } }
  )
  if (!response.ok) return null
  const hooks = (await response.json()) as Array<{
    id?: unknown
    idModel?: unknown
    callbackURL?: unknown
  }>
  if (!Array.isArray(hooks)) return null
  const match = hooks.find((h) => h.idModel === boardId && h.callbackURL === callbackUrl)
  return typeof match?.id === 'string' && match.id ? match.id : null
}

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
    const providerError = new Error(`Trello API error ${response.status}: ${text}`)
    log.warn({ status: response.status, provider_message: text }, 'trello webhook refused')
    // A webhook for this token, board and callback URL can outlive a failed
    // delete; the existing one is the webhook to keep.
    if (/already exists/i.test(text)) {
      const existing = await findTrelloWebhook(apiKey, token, boardId, callbackUrl)
      if (existing) return existing
      throw providerError
    }
    // Trello answers 400 naming the callback URL when its HEAD check fails. Other
    // refusals keep Trello's wording for the caller.
    if (response.status === 400 && /\burl\b|callback/i.test(text)) {
      throw new ValidationError(
        'TRELLO_WEBHOOK_UNREACHABLE',
        "Trello could not reach this workspace's address. Check that it is public and served over HTTPS.",
        providerError
      )
    }
    throw providerError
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
