/**
 * Hook system types.
 *
 * Built-in event handlers use HookHandler. Integration providers use the
 * explicit IntegrationHook outcome contract in integrations/sync/outcomes.
 * Both share event inputs; the respective queues own delivery orchestration.
 */

import type { EventData } from './types'
import type { ContactEmail } from '@/lib/server/email/recipient'
import type { PrincipalId } from '@quackback/ids'
import type { TicketEmailKind, TicketEmailPurpose } from '@quackback/email/purposes'
import type { EmailFileLink } from '@quackback/email'

/**
 * Result of running a hook.
 */
export interface HookResult {
  success: boolean
  /** External ID used for API lookups (may be opaque UUID/numeric ID) */
  externalId?: string
  /** Human-friendly display label (e.g. "QUA-24", "#142"). Falls back to externalId in UI. */
  externalDisplayId?: string
  /** External URL (Linear issue URL, etc.) */
  externalUrl?: string
  /** Error message if failed */
  error?: string
  /** Whether this error is retryable (network issues, rate limits) */
  shouldRetry?: boolean
}

/**
 * Result of testing a hook connection.
 */
export interface TestResult {
  ok: boolean
  error?: string
}

/**
 * Per-invocation context passed to handlers by the BullMQ worker.
 * Lets idempotency-sensitive handlers (webhook, AI) dedupe on the job
 * ID before doing any side-effect.
 */
export interface HookRunContext {
  /** BullMQ job ID for the dispatch. May be undefined for ad-hoc test
   *  callers; handlers must treat that case as "no dedup, just run". */
  jobId?: string
  /**
   * True when the queue will not run this job again if this attempt fails, so
   * a handler can tell an expected, retried failure (a warning) from the one
   * that loses the delivery (an error). Undefined for ad-hoc callers, which
   * handlers treat as final.
   */
  finalAttempt?: boolean
}

/**
 * Hook handler interface.
 *
 * Built-in hooks (email, notification, webhook, workflow) run once per target.
 */
export interface HookHandler {
  /**
   * Run the hook for a single target.
   *
   * @param event - The event that triggered the hook
   * @param target - Where to send (channel, email, webhook URL, etc.)
   * @param config - Hook-specific configuration (tokens, settings, etc.)
   * @param ctx - Per-invocation runtime context. `jobId` is the BullMQ
   *   job ID, used for idempotency dedup so worker crashes don't
   *   re-fire side-effects (webhook deliveries, OpenAI calls, etc.).
   *   Optional so existing handlers and unit tests can keep their
   *   old call signature; new handlers should opt in.
   */
  run(
    event: EventData,
    target: unknown,
    config: Record<string, unknown>,
    ctx?: HookRunContext
  ): Promise<HookResult>

  /**
   * Test the connection to the external service.
   * Optional - only needed for OAuth integrations.
   */
  testConnection?(config: Record<string, unknown>): Promise<TestResult>
}

/**
 * A resolved hook target from the database.
 * Returned by getHookTargets() in the orchestration layer.
 */
export interface HookTarget {
  /** Hook type: 'slack', 'discord', 'email', 'webhook', 'linear' */
  type: string
  /** Hook-specific target (channel, email address, webhook URL, etc.) */
  target: unknown
  /** Hook-specific config (access token, workspace name, etc.) */
  config: Record<string, unknown>
  /** Stable sink-owned identity used to derive an idempotent delivery job id. */
  deliveryKey?: string
}

// ============================================================================
// Hook-specific target/config types
// ============================================================================

/**
 * Email hook target and config.
 */
export interface EmailTarget {
  /**
   * Resolved at CONSTRUCTION, in targets.ts, through resolveContactRecipients.
   *
   * Note the honest limit: hook targets are JSON-serialised through the outbox,
   * so the brand does not survive the round trip and the delivery handler casts
   * it back. The guarantee is about where the address came from, not about the
   * type at the far end. Resolving at delivery time instead would cost a query
   * per recipient per fan-out and break payload-based idempotency.
   */
  email: ContactEmail
  name?: string
  unsubscribeUrl: string
  /**
   * The person the email is for. The delivery handler reads it at send time
   * to hold back automated email to someone blocked since the event. Absent on
   * a target queued before it was added.
   */
  principalId?: PrincipalId
}

export interface EmailConfig {
  workspaceName: string
  postUrl: string
  postTitle: string
  previousStatus?: string
  newStatus?: string
  commenterName?: string
  commentPreview?: string
  isTeamMember?: boolean
  /** The recipient wrote the post. Absent (a job queued before this field) reads as a follower. */
  isPostAuthor?: boolean
  /** post.mentioned: who mentioned the recipient (null when unknown). */
  mentionerName?: string | null
  /**
   * The files of the comment (or, for a post mention, the post) the email
   * shows, by their absolute stable links. Absent when there are none, and on
   * a job queued before emails listed files.
   */
  attachments?: EmailFileLink[]
  logoUrl?: string
  /** Link to the portal's per-type x per-channel notification preferences
   *  page. Not token-based — requires the recipient to be logged in. */
  preferencesUrl?: string
  /** The surface's From as resolved at enqueue (sender-resolver.ts); re-checked
   *  at send. Absent = EMAIL_FROM. */
  from?: string
  /** The resolved address's sender name; used only while that address sends. */
  fromDisplayName?: string
}

/**
 * Email config for the team's decision on a held post or comment, built by
 * `getModerationDecisionTargets`. A rejection carries no `postUrl`: the item
 * is gone.
 */
export interface ModerationDecisionEmailConfig {
  item: 'post' | 'comment'
  decision: 'approved' | 'rejected'
  postTitle: string
  postUrl?: string
  workspaceName: string
  logoUrl?: string
  preferencesUrl?: string
  from?: string
  fromDisplayName?: string
}

/**
 * Ticket lifecycle email config (support platform): its own shape instead of
 * widening the post-specific EmailConfig — the email hook casts per branch,
 * the same way the changelog/status branches do.
 */
export interface TicketEmailConfig {
  /** Which of the eight copy-map kinds to render. */
  kind: TicketEmailKind
  /** Why it is sent, set where the audience is known (the target builder).
   *  Absent on a job queued before purposes existed. */
  purpose?: TicketEmailPurpose
  /** Customer-facing kinds: the requester (default) or a customer the ticket
   *  was shared with, whom the copy never calls its owner. */
  audience?: 'requester' | 'participant'
  workspaceName: string
  /** Formatted reference, e.g. "#142". */
  ticketLabel: string
  /** Ticket title (SLA kinds carry the counterpart identifier instead). */
  title: string
  ctaUrl: string
  /** Ticket id — the deterministic threading root derives from it. */
  ticketId?: string
  messageBody?: string
  authorName?: string
  statusChange?: { previousLabel: string | null; newLabel: string | null }
  /** B22: kind 'status_resolved' — a null-publicStage close ("Won't do",
   *  "Duplicate") renders generic "was closed" copy (the internal status name
   *  never reaches the customer). Absent/false keeps the resolved copy. */
  closedGeneric?: boolean
  clockLabel?: string
  dueLabel?: string
  /** SLA kinds: the clock and due time, for labels in the reader's language. */
  clock?: string
  dueAt?: string
  /** Ticket From (resolveTicketSender result, sender-resolver.ts); absent = EMAIL_FROM. */
  from?: string
  /** The resolved address's sender name (requester mail only); used only while
   *  that address sends, else the workspace name. */
  fromDisplayName?: string
  /** Signed per-ticket inbound reply address; absent = no reply-by-email. */
  replyTo?: string
  logoUrl?: string
  preferencesUrl?: string
}

/**
 * Internal-note @-mention email config. Its own shape rather than a widened
 * EmailConfig (which is post-specific) or TicketEmailConfig (a note mention
 * carries no requester-facing ticket fields), matching how every other
 * non-post branch of the email hook casts.
 */
export interface NoteMentionEmailConfig {
  workspaceName: string
  /** The note's conversation; absent for a note on a ticket's own thread. */
  conversationId?: string
  /** Set for a note on a ticket's own thread. */
  ticketId?: string
  /** Display name of the teammate who wrote the note. */
  authorName: string
  /** Plain-text note preview, already truncated at the emit site. */
  preview: string
  /** Admin inbox deep link — the note body is internal, so never the portal. */
  ctaUrl: string
  logoUrl?: string
  preferencesUrl?: string
}
