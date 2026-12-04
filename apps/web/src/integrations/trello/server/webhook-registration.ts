/**
 * Trello webhook registration for inbound status sync.
 *
 * A webhook watches one model (the configured board) and is owned by the
 * member token. Trello sends HEAD to the callback URL before creating it and
 * refuses the webhook unless that check returns 200.
 *
 * Trello takes the key and token in the URL, so transport errors (which can
 * carry the URL) are reduced to a code, and provider text is scrubbed of both
 * before it is logged or stored.
 */
import { ValidationError } from '@/lib/shared/errors'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
import { logger } from '@/lib/server/logger'

const TRELLO_API = 'https://api.trello.com/1'
const MAX_PROVIDER_TEXT = 500

function log() {
  return logger.child({ component: 'trello-webhook-registration' })
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && code) return code
  const name = (error as { name?: unknown } | null)?.name
  return typeof name === 'string' && name ? name : 'unknown'
}

/** Send a request without letting the URL (and its credentials) ride out on an error. */
async function trelloFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await integrationFetch(url, init)
  } catch (error) {
    throw new Error(`Trello request failed: ${errorCode(error)}`)
  }
}

function scrub(text: string, apiKey: string, token: string): string {
  let out = text
  if (token) out = out.replaceAll(token, '[token]')
  if (apiKey) out = out.replaceAll(apiKey, '[key]')
  return out.slice(0, MAX_PROVIDER_TEXT)
}

/** The token's active webhook on this board at this callback URL, if Trello lists one. */
async function findTrelloWebhook(
  apiKey: string,
  token: string,
  boardId: string,
  callbackUrl: string
): Promise<string | null> {
  try {
    const params = new URLSearchParams({ key: apiKey, token })
    const response = await integrationFetch(
      `${TRELLO_API}/tokens/${encodeURIComponent(token)}/webhooks?${params}`,
      { headers: { Accept: 'application/json' } }
    )
    if (!response.ok) {
      log().warn({ status: response.status }, 'trello webhook list refused')
      return null
    }
    const hooks = (await response.json()) as unknown
    if (!Array.isArray(hooks)) return null
    const match = (
      hooks as Array<{ id?: unknown; idModel?: unknown; callbackURL?: unknown; active?: unknown }>
    ).find((h) => h?.idModel === boardId && h?.callbackURL === callbackUrl && h?.active !== false)
    return typeof match?.id === 'string' && match.id ? match.id : null
  } catch (error) {
    log().warn({ error_code: errorCode(error) }, 'trello webhook list failed')
    return null
  }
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
  const response = await trelloFetch(
    `${TRELLO_API}/tokens/${encodeURIComponent(token)}/webhooks?${params}`,
    { method: 'POST', headers: { Accept: 'application/json' } }
  )

  if (!response.ok) {
    const text = scrub(await response.text(), apiKey, token)
    const providerError = new Error(`Trello API error ${response.status}: ${text}`)
    // A webhook for this token, board and callback URL can outlive a failed
    // delete; the existing one is the webhook to keep.
    if (/already exists/i.test(text)) {
      const existing = await findTrelloWebhook(apiKey, token, boardId, callbackUrl)
      if (existing) {
        log().info({ external_webhook_id: existing }, 'trello webhook adopted')
        return existing
      }
    }
    log().warn({ status: response.status, provider_message: text }, 'trello webhook refused')
    // Trello answers 400 naming the callback URL when its HEAD check fails. Other
    // refusals (including an unmatched duplicate) keep Trello's wording for the caller.
    if (
      response.status === 400 &&
      /\burl\b|callback/i.test(text) &&
      !/already exists/i.test(text)
    ) {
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
  const response = await trelloFetch(
    `${TRELLO_API}/webhooks/${encodeURIComponent(webhookId)}?${params}`,
    { method: 'DELETE' }
  )
  if (!response.ok && response.status !== 404) {
    throw new Error(`Trello API error ${response.status}`)
  }
}
