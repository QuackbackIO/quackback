/**
 * Shared utilities for hooks.
 *
 * stripHtml, truncate, formatStatus, getStatusEmoji are canonical in
 * @/lib/shared/utils/string and re-exported here for existing consumers.
 */

import type { EventData } from './types'

/** Both customer webhooks and installed apps receive the public event body.
 * Routing handoffs and run identifiers are for the workflow consumer only. */
export function webhookEventData(event: EventData) {
  if (event.type === 'conversation.status_changed') {
    const { workflowRunId: _internal, assistantResolution: _resolution, ...data } = event.data
    return data
  }
  if (event.type !== 'conversation.created' && event.type !== 'assistant.handed_off')
    return event.data
  const { routeAfterWorkflows: _internal, ...data } = event.data
  return data
}

export { stripHtml, truncate, formatStatus, getStatusEmoji } from '@/lib/shared/utils/string'

const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ECONNREFUSED',
  'ConnectionRefused', // Bun's fetch error code
  // Provider send-rate limits. SES's older `Throttling` arrives as a 400, which
  // the status check below would read as a rejected message.
  'TooManyRequestsException',
  'Throttling',
  'ThrottlingException',
])

/**
 * Check if an error is retryable (network issues, rate limits, server errors).
 * Checks both `status` and `code` sequentially so errors with both properties
 * are fully evaluated.
 */
export function isRetryableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false

  // AbortError from fetch timeout
  if (error instanceof Error && error.name === 'AbortError') return true

  if ('status' in error) {
    const status = Number((error as { status: unknown }).status)
    if (status === 429 || (status >= 500 && status < 600)) return true
  }

  if ('code' in error) {
    const code = String((error as { code: unknown }).code)
    if (RETRYABLE_CODES.has(code)) return true
  }

  return false
}
