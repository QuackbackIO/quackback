/**
 * Slack hook handler.
 * Sends messages to Slack channels when events occur.
 */

import type { WebClient } from '@slack/web-api'
import { slackClient } from '@/integrations/slack/server/client'
import { recordDeliveryOutcome } from '@/lib/server/integrations/sync/transport'
import type { IntegrationHook, DeliveryOutcome } from '@/lib/server/integrations/sync/outcomes'
import type { EventData } from '@/lib/server/events/types'
import { buildSlackMessage, buildSlackMonitorAlert } from '@/integrations/slack/server/message'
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

const log = logger.child({ component: 'slack' })

/**
 * Slack hook target.
 */
export interface SlackTarget {
  channelId: string
}

/**
 * Slack hook config.
 */
export interface SlackConfig {
  accessToken: string
  /** Portal base URL for constructing post links */
  rootUrl: string
  links?: SectionOrigins
  integrationId: string
}

// OAuth errors that indicate token is invalid/expired (don't retry these)
const AUTH_ERRORS = ['invalid_auth', 'token_revoked', 'token_expired', 'account_inactive']

/**
 * Extract Slack error code from various error formats.
 */
function getSlackErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined

  const err = error as Record<string, unknown>
  const data = err.data as Record<string, unknown> | undefined

  return (data?.error ?? err.error ?? err.code) as string | undefined
}

/**
 * Check if an error is an OAuth authentication failure.
 */
function isAuthError(error: unknown): boolean {
  const code = getSlackErrorCode(error)
  return code !== undefined && AUTH_ERRORS.includes(code)
}

function slackDeliveryError(error: unknown): DeliveryOutcome {
  const code = getSlackErrorCode(error)
  if (isAuthError(error)) return { state: 'auth_required', errorCode: 'authentication' }
  if (code === 'slack_webapi_rate_limited_error' || code === 'ratelimited') {
    const seconds = Number((error as { retryAfter?: unknown }).retryAfter)
    return {
      state: 'retry_wait',
      errorCode: 'unavailable',
      ...(Number.isFinite(seconds) && seconds >= 0
        ? { retryAfterMs: Math.ceil(seconds * 1000) }
        : {}),
    }
  }
  // Slack platform errors are explicit rejections; transport/HTTP failures can be ambiguous.
  if (
    error &&
    typeof error === 'object' &&
    (error as { code?: string }).code === 'slack_webapi_platform_error'
  )
    return { state: 'failed', errorCode: 'provider_failed' }
  return { state: 'uncertain', errorCode: 'outcome_unknown' }
}

/**
 * Post a message to a channel, auto-joining public channels if needed.
 */
async function postMessage(
  client: WebClient,
  channelId: string,
  message: { text: string; blocks?: unknown[]; thread_ts?: string }
): Promise<{ ok?: boolean; ts?: string; error?: string }> {
  try {
    return await client.chat.postMessage({
      channel: channelId,
      unfurl_links: false,
      unfurl_media: false,
      ...message,
    })
  } catch (error) {
    const errorCode = getSlackErrorCode(error)
    log.debug({ error_code: errorCode }, 'post message failed, evaluating retry')

    // If not in channel, try to join (only works for public channels)
    if (errorCode === 'not_in_channel' || errorCode === 'channel_not_found') {
      log.debug({ channel_id: channelId }, 'attempting to join channel')
      const joinResult = await client.conversations.join({ channel: channelId })
      if (joinResult.ok) recordDeliveryOutcome({ state: 'succeeded' })

      if (!joinResult.ok) {
        log.warn({ channel_id: channelId, join_error: joinResult.error }, 'failed to join channel')
        throw new Error(
          `Cannot post to this channel. Please invite the bot to the channel first.`,
          { cause: error }
        )
      }

      log.debug({ channel_id: channelId }, 'joined channel, retrying message')
      return await client.chat.postMessage({
        channel: channelId,
        unfurl_links: false,
        unfurl_media: false,
        ...message,
      })
    }

    throw error
  }
}

/**
 * A monitor alert. A Down alert is a new message, recorded so what follows
 * finds it. When its incident posts, that message is edited in place (links
 * gone, the public title) and a new message is posted too, since an edit
 * notifies nobody. A recovery replies in the alert's thread. Without the
 * original message, each posts as a new message.
 */
async function deliverMonitorAlert(
  client: WebClient,
  route: { integrationId: string; channelId: string },
  alert: MonitorAlert,
  rootUrl: string
): Promise<DeliveryOutcome> {
  const { findDownAlertMessage, monitorAlertReceipt } =
    await import('@/lib/server/integrations/monitor-alert-messages')
  const message = buildSlackMonitorAlert(alert, rootUrl)
  const follows = followsDownAlert(alert)
  const original =
    follows && alert.downtimeId
      ? await findDownAlertMessage({ provider: 'slack', ...route, downtimeId: alert.downtimeId })
      : null

  if (follows === 'edit') {
    if (original) {
      // An alert someone deleted, or one too old to edit, still gets the new message.
      try {
        await client.chat.update({
          channel: route.channelId,
          ts: original,
          text: message.text,
          blocks: message.blocks as never,
        })
      } catch (error) {
        log.warn({ error_code: getSlackErrorCode(error) }, 'could not edit the down alert')
      }
    }
  }

  const result = await postMessage(client, route.channelId, {
    ...message,
    ...(follows === 'thread' && original ? { thread_ts: original } : {}),
  })
  if (result.ok !== true) return { state: 'uncertain', errorCode: 'outcome_unknown' }
  log.info({ channel_id: route.channelId, message_ts: result.ts }, 'posted monitor alert')
  return {
    state: 'succeeded',
    result: monitorAlertReceipt(result.ts, alert.kind, route.channelId),
  }
}

export const slackHook: IntegrationHook = {
  async run(event: EventData, target: unknown, config: unknown): Promise<DeliveryOutcome> {
    const { channelId } = target as SlackTarget
    const { accessToken, rootUrl, links, integrationId } = config as SlackConfig

    const { supportAlertHold } = await import('@/lib/server/integrations/support-alerts')
    const held = await supportAlertHold(event, { integrationId, channelId })
    if (held) {
      log.debug({ event_type: event.type, reason: held }, 'support notice held back')
      return { state: 'succeeded' }
    }

    log.debug({ event_type: event.type, channel_id: channelId }, 'processing hook event')

    // A monitor event is a team alert, for a channel chosen for it.
    if (isMonitorAlertEvent(event.type)) {
      const alert = await monitorAlertFor(event)
      if (!alert) return { state: 'succeeded' }
      const client = slackClient(accessToken, {
        retryConfig: { retries: 0 },
        timeout: 20_000,
        rejectRateLimitedCalls: true,
      })
      try {
        return await deliverMonitorAlert(client, { integrationId, channelId }, alert, rootUrl)
      } catch (error) {
        log.error({ err: error, error_code: getSlackErrorCode(error) }, 'hook delivery failed')
        return slackDeliveryError(error)
      }
    }

    // A status event posts only what the public status page shows.
    const status = await statusNoticeFor(event)
    const message = buildSlackMessage(event, hookLinks({ rootUrl, links }), status)
    if (!message) {
      log.debug({ event_type: event.type }, 'event produces no slack message, skipping')
      return { state: 'succeeded' }
    }

    const client = slackClient(accessToken, {
      retryConfig: { retries: 0 },
      timeout: 20_000,
      rejectRateLimitedCalls: true,
    })

    try {
      const result = await postMessage(client, channelId, message)

      if (result.ok) {
        log.info({ channel_id: channelId, message_ts: result.ts }, 'posted message to channel')
      } else {
        log.error({ channel_id: channelId, error_code: result.error }, 'failed to post message')
      }

      return result.ok === true
        ? { state: 'succeeded', result: { externalId: result.ts } }
        : { state: 'uncertain', errorCode: 'outcome_unknown' }
    } catch (error) {
      const errorCode = getSlackErrorCode(error)
      log.error({ err: error, error_code: errorCode }, 'hook delivery failed')

      return slackDeliveryError(error)
    }
  },

  async testConnection(config: unknown): Promise<{ ok: boolean; error?: string }> {
    const { accessToken } = config as SlackConfig
    try {
      const client = slackClient(accessToken)
      const result = await client.auth.test()
      return { ok: result.ok === true, error: result.error }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Connection failed' }
    }
  },
}
