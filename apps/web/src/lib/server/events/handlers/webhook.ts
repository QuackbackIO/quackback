/**
 * Webhook hook handler.
 * Delivers events to external HTTP endpoints with HMAC signing.
 *
 * The events queue handles retries and counts permanent endpoint failures.
 * This handler only resets failureCount on success.
 */

import type { HookHandler, HookResult, HookRunContext } from '../hook-types'
import type { EventData } from '../types'
import type { WebhookTarget, WebhookConfig } from '../integrations/webhook/constants'
import type { WebhookId } from '@quackback/ids'
import { safeFetch, SsrfError, TimeoutError } from '@/lib/server/content/ssrf-guard'
import { isRetryableError, webhookEventData } from '../hook-utils'
import {
  claimHookDelivery,
  hookDeliveryReceipt,
  completeHookDelivery,
  failHookDelivery,
  releaseHookDelivery,
} from '../hook-idempotency'
import { EVENTS_LEASE_MS, RetryAfterError } from '@/lib/server/jobs/definitions'
import { db, webhooks, events, eq } from '@/lib/server/db'
import { decryptWebhookSecret } from '@/lib/server/domains/webhooks/encryption'
import { webhookSignatureHeaders } from '@/lib/server/domains/webhooks/signing'
import { logger } from '@/lib/server/logger'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'

export type { WebhookTarget, WebhookConfig }

const log = logger.child({ component: 'webhook' })

const TIMEOUT_MS = 5_000 // 5s timeout for single attempt
const USER_AGENT = 'Quackback-Webhook/1.0 (+https://quackback.io)'

/**
 * Delivery is at-least-once: receivers deduplicate on the event id. A send
 * claim that is still 'processing' after the events lease belongs to a worker
 * that lost the job (it crashed or stalled mid-send), so the next attempt
 * takes it over and sends again rather than guessing the outcome.
 */
export const WEBHOOK_CLAIM_STALE_MS = EVENTS_LEASE_MS

/** Another attempt holds a recent send claim. Retry once it goes stale. */
export class WebhookSendInFlight extends RetryAfterError {
  constructor(retryAfterMs: number) {
    super('Webhook send still in flight on another attempt', retryAfterMs)
    this.name = 'WebhookSendInFlight'
  }
}

const PREVIOUSLY_FAILED: HookResult = {
  success: false,
  shouldRetry: false,
  error: 'Webhook delivery previously failed',
}

export const webhookHook: HookHandler = {
  async run(
    event: EventData,
    target: unknown,
    config: unknown,
    ctx?: HookRunContext
  ): Promise<HookResult> {
    const { webhookId } = config as WebhookConfig

    // Paused after the plan limits grace on a plan without webhooks. The event
    // is dropped, not held: success ends the job without a retry, and the
    // endpoint, its secret and its failure count are left as they are.
    if (await isFeaturePaused('webhooks')) {
      log.info(
        { event_type: event.type, webhook_id: webhookId },
        'webhooks paused on this plan; event dropped'
      )
      return { success: true }
    }

    // A confirmed send survives losing the queue acknowledgement, even
    // if the endpoint was edited or removed between attempts.
    const jobId = ctx?.jobId
    const prior = jobId ? await hookDeliveryReceipt(jobId) : undefined
    if (prior?.outcome === 'completed') return { success: true }

    // Delivery-time re-validation (mirrors the app-webhook hook): the
    // enqueue-time snapshot — including the queued target URL — is superseded
    // by the live row, so a webhook disabled, soft-deleted, or re-pointed
    // between enqueue and delivery (or during retries) is honored.
    // The signing secret also never travels in the job payload (it would
    // otherwise sit in plaintext in the job row for the job's lifetime) — it's
    // loaded and decrypted here, right before it's needed.
    let secret: string
    let url: string
    try {
      const row = await db.query.webhooks.findFirst({
        where: eq(webhooks.id, webhookId),
        columns: { secret: true, url: true, status: true, deletedAt: true },
        // Older workers may have queued a delivery before checking the
        // subscription cutoff. Legacy events without an outbox row still pass.
        extras: (hook, { sql }) => ({
          predatesHook: sql<boolean>`exists (
            select 1 from ${events} e
            where e.event_id = ${event.id}
              and coalesce((e.context->>'writtenAt')::timestamptz, e.occurred_at) < ${hook.createdAt}
          )`.as('predates_hook'),
        }),
      })
      if (row?.predatesHook) return { success: true }
      if (prior?.outcome === 'failed') return PREVIOUSLY_FAILED
      if (!row || row.status !== 'active' || row.deletedAt !== null) {
        // Deleted or disabled after this delivery was enqueued — a retry
        // can't make it deliverable again.
        log.warn({ webhook_id: webhookId }, 'webhook no longer deliverable, skipping')
        return { success: false, error: 'Webhook not deliverable', shouldRetry: false }
      }
      secret = decryptWebhookSecret(row.secret)
      url = row.url
    } catch (error) {
      log.error({ err: error, webhook_id: webhookId }, 'failed to load webhook secret')
      return { success: false, error: 'Failed to load webhook secret', shouldRetry: true }
    }

    log.debug({ event_type: event.type, url }, 'processing webhook')

    // Build payload
    const payload = JSON.stringify({
      // Stable across BullMQ attempts so receivers can also deduplicate the
      // narrow crash-after-POST-before-ack window.
      id: event.id,
      type: event.type,
      createdAt: event.timestamp,
      data: webhookEventData(event),
    })

    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      ...webhookSignatureHeaders(secret, payload),
      'X-Quackback-Event': event.type,
    }

    // Claim just before sending, so a crash while preparing leaves no claim
    // behind. On the final attempt any earlier claim is taken over: one
    // duplicate is better than dropping the event.
    const staleAfterMs = ctx?.finalAttempt ? 0 : WEBHOOK_CLAIM_STALE_MS
    if (!(await claimHookDelivery(jobId, 'webhook', staleAfterMs))) {
      const held = jobId ? await hookDeliveryReceipt(jobId) : undefined
      if (held?.outcome === 'completed') return { success: true }
      if (held?.outcome === 'failed') return PREVIOUSLY_FAILED
      if (held?.outcome === 'processing') {
        throw new WebhookSendInFlight(Math.max(1_000, WEBHOOK_CLAIM_STALE_MS - held.ageMs + 1_000))
      }
      // The other attempt released its claim after a retryable failure.
      return {
        success: false,
        error: 'Webhook send released by another attempt',
        shouldRetry: true,
      }
    }
    let response: Response
    try {
      // safeFetch is the single SSRF chokepoint: it validates the host, then
      // pins the connection to the validated IP (no second DNS resolution),
      // closing the TOCTOU the bare fetch left open, and never follows a
      // redirect. Replaces this handler's own divergent private-IP guard.
      response = await safeFetch(url, {
        method: 'POST',
        headers,
        body: payload,
        timeoutMs: TIMEOUT_MS,
        // Only takes effect for the e2e suite's own sink, behind the harness gate.
        allowE2eWebhookSink: true,
      })
    } catch (error) {
      // An SSRF-blocked target (private/internal IP, bad scheme) never becomes
      // valid on retry — fail permanently, as the old pre-check did.
      if (error instanceof SsrfError) {
        log.error({ url, reason: error.message }, 'ssrf blocked')
        await settleClaim(jobId, false)
        return { success: false, error: error.message, shouldRetry: false }
      }
      // A timeout is transient — retry.
      if (error instanceof TimeoutError) {
        log.warn({ url }, 'webhook delivery timed out')
        await settleClaim(jobId, true)
        return { success: false, error: 'Request timeout', shouldRetry: true }
      }

      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      log.error({ err: error, url }, 'webhook delivery failed')
      const retryable = isRetryableError(error)
      await settleClaim(jobId, retryable)
      return { success: false, error: errorMsg, shouldRetry: retryable }
    }
    if (!response.ok) {
      const error = `HTTP ${response.status}`
      log.warn({ url, status: response.status }, 'webhook delivery failed')
      const retryable = response.status >= 500 || response.status === 429
      await settleClaim(jobId, retryable)
      return { success: false, error, shouldRetry: retryable }
    }
    // The receiver has the event. A database error saving the receipt must
    // not turn into a retry, which would send it again: log it and finish.
    // The claim stays 'processing', so only a crash before the queue
    // acknowledges this job could resend it (at-least-once).
    try {
      await completeHookDelivery(jobId)
    } catch (err) {
      log.error(
        { err, event_id: event.id, webhook_id: webhookId },
        'webhook delivered but its receipt was not saved'
      )
    }
    log.info({ event_type: event.type, url }, 'webhook delivered')
    await updateWebhookSuccess(webhookId)
    return { success: true }
  },
}

/**
 * Record a failed send: release the claim so the next attempt sends again,
 * or keep it as a terminal failure. A database error here leaves the claim
 * 'processing', which the next attempt takes over once it is stale, so it is
 * logged rather than allowed to change the attempt's outcome.
 */
async function settleClaim(jobId: string | undefined, retryable: boolean): Promise<void> {
  try {
    if (retryable) await releaseHookDelivery(jobId)
    else await failHookDelivery(jobId)
  } catch (err) {
    log.error({ err, job_id: jobId, retryable }, 'failed to record webhook send outcome')
  }
}

/**
 * Update webhook on successful delivery.
 */
async function updateWebhookSuccess(webhookId: WebhookId): Promise<void> {
  try {
    const lastTriggeredAt = new Date()
    // A single statement still needs a dedicated connection. Otherwise
    // the driver can queue visitor reads behind a locked webhook row.
    await db.transaction(async (tx) => {
      await tx
        .update(webhooks)
        .set({ failureCount: 0, lastTriggeredAt, lastError: null })
        .where(eq(webhooks.id, webhookId))
    })
  } catch (error) {
    log.error({ err: error, webhook_id: webhookId }, 'failed to update webhook success status')
  }
}
