import { deliveryError, httpDeliveryFailure } from '@/lib/server/integrations/sync/outcomes'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
/**
 * Discord hook handler.
 * Sends messages to Discord channels when events occur.
 */

import type { IntegrationHook, DeliveryOutcome } from '@/lib/server/integrations/sync/outcomes'
import type { EventData } from '@/lib/server/events/types'
import {
  buildDiscordMessage,
  buildDiscordMonitorAlert,
} from '@/integrations/discord/server/message'
import { logger } from '@/lib/server/logger'
import { hookLinks } from '@/lib/server/integrations/message-utils'
import { statusNoticeFor } from '@/lib/server/integrations/chat-status-notice'
import {
  followsDownAlert,
  isMonitorAlertEvent,
  monitorAlertFor,
} from '@/lib/server/integrations/chat-monitor-alert'
import type { MonitorAlert } from '@/lib/shared/status-monitor-alert'
import type { SectionOrigins } from '@/lib/shared/section-links'

const log = logger.child({ component: 'discord' })

const DISCORD_API = 'https://discord.com/api/v10'

export interface DiscordTarget {
  channelId: string
}

export interface DiscordConfig {
  accessToken: string
  rootUrl: string
  links?: SectionOrigins
  integrationId: string
}

/**
 * A monitor alert. A Down alert is a new message, recorded so what follows
 * finds it. When its incident posts, that message is edited in place (links
 * gone, the public title) and a new message is posted too, since an edit
 * notifies nobody. A recovery replies to the alert. Without the original
 * message, each posts as a new message.
 */
async function deliverMonitorAlert(
  accessToken: string,
  route: { integrationId: string; channelId: string },
  alert: MonitorAlert,
  rootUrl: string
): Promise<DeliveryOutcome> {
  const { findDownAlertMessage, monitorAlertReceipt } =
    await import('@/lib/server/integrations/monitor-alert-messages')
  const message = buildDiscordMonitorAlert(alert, rootUrl)
  const follows = followsDownAlert(alert)
  const original =
    follows && alert.downtimeId
      ? await findDownAlertMessage({ provider: 'discord', ...route, downtimeId: alert.downtimeId })
      : null
  const headers = { Authorization: `Bot ${accessToken}`, 'Content-Type': 'application/json' }
  const channelUrl = `${DISCORD_API}/channels/${route.channelId}/messages`

  if (follows === 'edit') {
    if (original) {
      const edited = await integrationFetch(`${channelUrl}/${original}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } }),
      })
      // An alert someone deleted still gets the new message.
      if (!edited.ok) log.warn({ status: edited.status }, 'could not edit the down alert')
    }
  }

  const response = await integrationFetch(channelUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...message,
      allowed_mentions: { parse: [] },
      ...(follows === 'thread' && original
        ? { message_reference: { message_id: original, fail_if_not_exists: false } }
        : {}),
    }),
  })
  if (!response.ok) return httpDeliveryFailure(response)
  const data = (await response.json()) as { id: string }
  log.info({ channel_id: route.channelId, message_id: data.id }, 'posted monitor alert')
  return { state: 'succeeded', result: monitorAlertReceipt(data.id, alert.kind, route.channelId) }
}

export const discordHook: IntegrationHook = {
  async run(event: EventData, target: unknown, config: unknown): Promise<DeliveryOutcome> {
    const { channelId } = target as DiscordTarget
    const { accessToken, rootUrl, links, integrationId } = config as DiscordConfig

    const { supportAlertHold } = await import('@/lib/server/integrations/support-alerts')
    const held = await supportAlertHold(event, { integrationId, channelId })
    if (held) {
      log.debug({ event_type: event.type, reason: held }, 'support notice held back')
      return { state: 'succeeded' }
    }

    log.debug({ event_type: event.type, channel_id: channelId }, 'processing event')

    // A monitor event is a team alert, for a channel chosen for it.
    if (isMonitorAlertEvent(event.type)) {
      const alert = await monitorAlertFor(event)
      if (!alert) return { state: 'succeeded' }
      try {
        return await deliverMonitorAlert(accessToken, { integrationId, channelId }, alert, rootUrl)
      } catch (error) {
        log.error({ err: error, channel_id: channelId }, 'message delivery failed')
        return deliveryError(error)
      }
    }

    // A status event posts only what the public status page shows.
    const status = await statusNoticeFor(event)
    const message = buildDiscordMessage(event, hookLinks({ rootUrl, links }), status)
    if (!message) {
      log.debug({ event_type: event.type }, 'event produces no discord message, skipping')
      return { state: 'succeeded' }
    }

    try {
      const response = await integrationFetch(`${DISCORD_API}/channels/${channelId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bot ${accessToken}`,
          'Content-Type': 'application/json',
        },
        // Customer text is quoted in posts: never let it ping anyone.
        body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } }),
      })

      if (!response.ok) {
        return httpDeliveryFailure(response)
      }

      const data = (await response.json()) as { id: string }
      log.info({ channel_id: channelId, message_id: data.id }, 'message posted')

      return { state: 'succeeded', result: { externalId: data.id } }
    } catch (error) {
      log.error({ err: error, channel_id: channelId }, 'message delivery failed')

      return deliveryError(error)
    }
  },

  async testConnection(config: unknown): Promise<{ ok: boolean; error?: string }> {
    const { accessToken } = config as DiscordConfig
    try {
      const response = await integrationFetch(`${DISCORD_API}/users/@me`, {
        headers: { Authorization: `Bot ${accessToken}` },
      })
      return { ok: response.ok, error: response.ok ? undefined : `HTTP ${response.status}` }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Connection failed' }
    }
  },
}
