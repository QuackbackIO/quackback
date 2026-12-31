/**
 * Trello inbound webhook handler.
 *
 * Receives card movement events for two-way status sync. The body is signed, but
 * the event is still only a trigger: the card is read back with the stored
 * credentials so the status and board come from Trello's current state. Scope is
 * checked by board, because a status change moves the card out of the configured
 * list.
 */

import { createHmac, timingSafeEqual } from 'crypto'
import type {
  InboundWebhookHandler,
  InboundWebhookResult,
} from '@/lib/server/integrations/inbound-types'
import { isoTimestamp } from '@/lib/server/integrations/inbound-time'
import { getTrelloCardList, type TrelloCardList } from '@/integrations/trello/server/boards'

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function deliveryWebhookId(body: string): string | null {
  try {
    const payload = JSON.parse(body) as { webhook?: { id?: unknown } }
    return nonEmptyString(payload.webhook?.id)
  } catch {
    return null
  }
}

export const trelloInboundHandler: InboundWebhookHandler = {
  statusMode: 'automatic',
  handshake(request: Request): Response | null {
    // Trello checks the callback URL with HEAD before it creates the webhook.
    return request.method === 'HEAD' ? new Response(null, { status: 200 }) : null
  },

  /**
   * Trello signs with the app's API secret over the body plus the callback URL
   * given at registration, so the per-integration secret and the URL the request
   * arrived on are not used. The app secret can be shared across workspaces, so
   * the delivery must also name this workspace's webhook.
   */
  async verifySignature(
    request: Request,
    body: string,
    _secret: string,
    context?: { config: Record<string, unknown> }
  ): Promise<true | Response> {
    const signature = request.headers.get('x-trello-webhook')
    if (!signature) {
      return new Response('Missing signature', { status: 401 })
    }

    const { getPlatformCredentials } =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    const appSecret = nonEmptyString((await getPlatformCredentials('trello'))?.clientSecret)
    if (!appSecret) {
      return new Response('Trello credentials not configured', { status: 401 })
    }

    const config = context?.config ?? {}
    const { buildWebhookCallbackUrl } =
      await import('@/lib/server/integrations/webhook-registration')
    const callbackUrl =
      nonEmptyString(config.webhookCallbackUrl) ?? buildWebhookCallbackUrl('trello')
    const hash = createHmac('sha1', appSecret)
      .update(body + callbackUrl)
      .digest('base64')

    const expected = Buffer.from(hash)
    const actual = Buffer.from(signature)
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return new Response('Invalid signature', { status: 401 })
    }

    // Without a registered webhook id there is nothing to bind the delivery to.
    const webhookId = nonEmptyString(config.externalWebhookId)
    if (!webhookId || deliveryWebhookId(body) !== webhookId) {
      return new Response('Unknown webhook', { status: 401 })
    }

    return true
  },

  async parseStatusChange(
    body: string,
    config: Record<string, unknown>,
    secrets: Record<string, unknown>
  ): Promise<InboundWebhookResult | null> {
    const payload = JSON.parse(body) as {
      action?: {
        type: string
        date?: string
        data?: {
          card?: { id: string }
          listAfter?: { name: string }
          listBefore?: { name: string }
        }
      }
    }

    // Only handle card movement between lists
    if (payload.action?.type !== 'updateCard') return null
    if (!payload.action.data?.listAfter || !payload.action.data?.listBefore) return null
    if (!payload.action.data.card?.id) return null

    const externalId = payload.action.data.card.id
    const channelId = nonEmptyString(config.channelId)
    const boardId = nonEmptyString(config.boardId)
    const apiKey = nonEmptyString(config.apiKey)
    const token = nonEmptyString(secrets.accessToken)
    if (!channelId || !boardId || !apiKey || !token) {
      return {
        externalId,
        externalStatus: payload.action.data.listAfter.name,
        eventType: 'card.moved',
      }
    }

    let card: TrelloCardList
    try {
      card = await getTrelloCardList(apiKey, token, externalId)
    } catch (error) {
      // A deleted card has no status to apply. Other failures retain the receipt for retry.
      if ((error as { status?: number }).status === 404) return null
      throw error
    }
    if (card.boardId !== boardId || !card.listName) return null

    return {
      externalId,
      externalStatus: card.listName,
      eventType: 'card.moved',
      destinationId: channelId,
      occurredAt: isoTimestamp(payload.action.date),
    }
  },
}
