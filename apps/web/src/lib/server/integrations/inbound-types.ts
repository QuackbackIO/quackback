/**
 * Inbound webhook handler interface.
 *
 * Each integration that supports inbound status sync implements this interface.
 * The central orchestrator calls verifySignature, then parseStatusChange,
 * then looks up the post and updates its status.
 */

/**
 * Result of parsing an inbound webhook payload.
 */
export interface InboundWebhookResult {
  presentation?: import('./types').RemotePresentation
  /** Verified scope: from a signed event, or confirmed by reading the item back from the connection. */
  destinationId?: string
  occurredAt?: string
  /** The external issue ID that changed status */
  externalId: string
  /** The new status name from the external platform */
  externalStatus: string
  /**
   * A broader status name to map when `externalStatus` has no mapping of its
   * own (GitHub's `Closed (not planned)` falls back to `Closed`), so a
   * mapping made before the finer status existed keeps applying.
   */
  fallbackStatus?: string
  /** Event type for logging (e.g. 'issue.updated', 'taskStatusUpdated') */
  eventType: string
  /**
   * Semantic open/closed transition, when the provider payload states it
   * outright (GitHub's `action: closed|reopened`). Most providers only report
   * a workflow-state change with a status name, so this stays undefined and
   * downstream copy falls back to naming the new status. Optional by design —
   * do NOT derive it heuristically from status names.
   */
  transition?: 'closed' | 'reopened'
}

/**
 * Handler interface for inbound webhooks from external platforms.
 */
export interface InboundWebhookHandler {
  /** Automatic adapters supply verified destination and revision evidence: from a signed event, or read back from the provider. */
  statusMode: 'automatic' | 'review'
  /** Acknowledge setup challenges without accepting events or storing untrusted secrets. */
  handshake?(request: Request): Response | null

  /**
   * For a provider with `destination.multiple`: which destination an incoming
   * delivery claims to come from, read from the unverified body only to pick
   * the secret to verify it with. Null when the body names none. Nothing is
   * trusted or written until the signature checks out with that secret.
   */
  destinationOf?(
    body: string,
    headers: Headers
  ): { externalId: string; externalKey?: string } | null

  /**
   * Verify the webhook signature/authenticity.
   * Returns `true` if valid, or a `Response` for handshake challenges or auth failures.
   * `context.config` is the stored integration config, for adapters whose signature
   * covers registration details (Trello signs over the callback URL it was given).
   */
  verifySignature(
    request: Request,
    body: string,
    secret: string,
    context?: { config: Record<string, unknown> }
  ): Promise<true | Response>

  /**
   * Runs in the durable worker. Return null for irrelevant events, an array
   * for batches, and throw on transient lookup failures so the receipt retries.
   */
  parseStatusChange(
    body: string,
    config: Record<string, unknown>,
    secrets: Record<string, unknown>
  ): Promise<InboundWebhookResult | InboundWebhookResult[] | null>
}
