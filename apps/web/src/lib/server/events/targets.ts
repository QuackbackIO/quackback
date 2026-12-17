/**
 * Hook target resolution.
 * Queries database to determine all targets for an event.
 */

import type {
  ChangelogId,
  ConversationId,
  ConversationMessageId,
  PostId,
  PostCommentId,
  PrincipalId,
  SegmentId,
  StatusIncidentId,
  TeamId,
  TicketId,
  UserId,
} from '@quackback/ids'
import {
  db,
  eq,
  and,
  inArray,
  isNull,
  isNotNull,
  principal,
  user,
  posts,
  boards,
  userSegments,
  conversations,
  conversationMessages,
  tickets,
  ticketConversations,
  conversationMessageMentions,
  type StatusIncidentImpact,
} from '@/lib/server/db'
import {
  resolveContactRecipients,
  contactRecipientFrom,
  type ContactEmail,
} from '@/lib/server/email/recipient'
import { formatTicketNumber } from '@/lib/shared/tickets'
import { isTeamMember } from '@/lib/shared/roles'
import { MODERATION_DECISION_EMAIL_MAX_AGE_DAYS } from '@/lib/shared/moderation-policy'
import { ticketEmailPurpose, type TicketEmailKind } from '@quackback/email/purposes'
import { isSupportTicketsEnabled } from '@/lib/server/domains/settings/settings.support'
import { canViewPost, type Actor } from '@/lib/server/policy'
import {
  getSubscribersForEvent,
  batchGetNotificationPreferences,
  batchGenerateUnsubscribeTokens,
  type Subscriber,
  type NotificationEventType,
} from '@/lib/server/domains/subscriptions/subscription.service'
import { shouldNotify } from '@/lib/server/domains/subscriptions/notification-matrix'
import {
  inScopeRecipients,
  type Candidate,
} from '@/lib/server/domains/notifications/recipient-scope'
import { currentOwnerOf, currentOwnerSql } from '@/lib/server/policy/current-owner'
import type { ScopedRow } from '@/lib/server/policy/row-scope'
import type { HookTarget, EmailTarget, NoteMentionEmailConfig } from './hook-types'
import { truncate } from './hook-utils'
import {
  commentPlainText,
  markdownToEmailText,
  mentionDirectivesToText,
  tiptapJsonToEmailText,
} from '@/lib/server/markdown-tiptap'
import { type HookContext } from './hook-context'
import { hookOrigins } from './hook-origins'
import {
  commentFileLinksForEmail,
  emailFileLinks,
  fileLinksConfig,
  postFileLinksForEmail,
} from './email-file-links'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'
import {
  isModerationDecisionEventType,
  type EventData,
  type EventActor,
  type EventStatusChangeComment,
  type ModerationDecisionPayload,
  type PostMergedPayload,
  type PostUnmergedPayload,
  type StatusIncidentEventData,
  type StatusIncidentUpdatedPayload,
} from './types'
import { logger } from '@/lib/server/logger'
import type { TiptapContent } from '@/lib/shared/db-types'
import { isProductEnabled, type ProductId } from '@/lib/shared/types/settings'
import { NotFoundError } from '@/lib/shared/errors'
import { isTestEvent } from './test-event'
import { emailPurposeOfTarget } from './email-switch-filter'
import { isEmailPurposeOn } from '@/lib/server/domains/settings/settings.email-switches'
import { loadApiKeyFeedbackAuthors } from '@/lib/server/domains/principals/principal-display'
import { DELETED_USER_PRINCIPAL_ID } from '@/lib/server/domains/principals/deleted-user-principal'
import { isBlockedCustomer } from '@/lib/server/domains/principals/blocking'

const log = logger.child({ component: 'targets' })

/**
 * Drop subscribers who can't view the post under its current board
 * audience + moderation state. Used by every notification fan-out path
 * (subscriber + @-mention) so an audience flip after the subscription
 * was created doesn't keep leaking content via email/in-app.
 *
 * Fast path: when the post is on a public-audience board AND published,
 * every authenticated subscriber passes — skip the per-principal
 * actor/segment lookup entirely. This is the common case for most
 * workspaces; only the audience-restricted minority pays the per-row
 * cost.
 */
async function filterSubscribersByPostAudience(
  postId: PostId,
  subscribers: Subscriber[],
  options: { includeDeletedPost?: boolean } = {}
): Promise<Subscriber[]> {
  if (subscribers.length === 0) return subscribers

  const postRows = await db
    .select({
      moderationState: posts.moderationState,
      principalId: posts.principalId,
      access: boards.access,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(posts.id, postId),
        // A rejected post is soft-deleted but still pending: its author may be
        // told about it as long as they could see it where it was held.
        options.includeDeletedPost ? undefined : isNull(posts.deletedAt),
        isNull(boards.deletedAt)
      )
    )
    .limit(1)

  const post = postRows[0]
  if (!post) {
    // Post was deleted or its board was deleted — drop everyone (no
    // delivery for a target that no longer exists).
    return []
  }

  // A private portal turns away anyone without a grant, whatever the board
  // says: someone made private (or removed from the allowed domains or
  // segments) after subscribing is not emailed what the portal now hides.
  // Teammates always pass. On a public portal everyone does.
  const { principalsWithPortalAccess } =
    await import('@/lib/server/domains/settings/portal-access.recipients')
  const admitted = await principalsWithPortalAccess(
    subscribers.map((s) => s.principalId as PrincipalId)
  )
  const allowed = subscribers.filter((s) => admitted.has(s.principalId as PrincipalId))
  if (allowed.length === 0) return allowed

  // Fast path: anonymous-tier view + published post — everyone is in.
  // (anonymous view tier is the access-matrix equivalent of the legacy
  // 'public' audience kind.)
  if (post.access?.view === 'anonymous' && post.moderationState === 'published') {
    return allowed
  }

  // Batch-load each subscriber's role + segments in one query.
  const principalIds = allowed.map((s) => s.principalId)
  const principals = await db
    .select({
      id: principal.id,
      role: principal.role,
      type: principal.type,
    })
    .from(principal)
    .where(inArray(principal.id, principalIds))
  const principalMap = new Map(principals.map((p) => [String(p.id), p]))

  const segmentRows = await db
    .select({
      principalId: userSegments.principalId,
      segmentId: userSegments.segmentId,
    })
    .from(userSegments)
    .where(inArray(userSegments.principalId, principalIds))
  const segmentsByPrincipal = new Map<string, Set<SegmentId>>()
  for (const row of segmentRows) {
    const key = String(row.principalId)
    const set = segmentsByPrincipal.get(key) ?? new Set<SegmentId>()
    set.add(row.segmentId as SegmentId)
    segmentsByPrincipal.set(key, set)
  }

  return allowed.filter((sub) => {
    const principalRow = principalMap.get(String(sub.principalId))
    if (!principalRow) return false
    const actor: Actor = {
      principalId: principalRow.id,
      role: (principalRow.role ?? null) as Actor['role'],
      principalType: principalRow.type as Actor['principalType'],
      segmentIds: segmentsByPrincipal.get(String(sub.principalId)) ?? new Set(),
    }
    return canViewPost(
      actor,
      { moderationState: post.moderationState, principalId: post.principalId },
      { access: post.access }
    ).allowed
  })
}

/**
 * Map system event types to notification event types
 */
function getNotificationEventType(eventType: string): NotificationEventType | null {
  switch (eventType) {
    case 'post.status_changed':
      return 'status_change'
    case 'comment.created':
      return 'comment'
    case 'changelog.published':
      // Use status_change to filter subscribers who want status/progress updates
      return 'status_change'
    default:
      return null
  }
}

/** Events that trigger subscriber email and in-app notifications */
export const SUBSCRIBER_EVENT_TYPES = [
  'post.status_changed',
  'comment.created',
  'changelog.published',
] as const
/** Events that resolve a single mentioned principal as the notification target */
export const MENTION_EVENT_TYPES = ['post.mentioned', 'comment.mentioned'] as const
/**
 * Get all hook targets for an event.
 * Gracefully handles errors - returns empty array on failure.
 */
export async function getHookTargets(event: EventData): Promise<HookTarget[]> {
  try {
    // WO-18 cutover: the resolver registry is the single resolution path. This
    // adapter reconstructs the DomainEvent from the legacy EventData and
    // delegates. Everything the old if-ladder did now lives in a resolver
    // (integration/webhook/notification/ai/summary), each independently tested.
    //
    // Dynamic imports break the load-time cycle: this module's notification
    // builders are imported BY the notification resolver, so a static import of
    // the registry here would evaluate that resolver (and its top-level
    // `new Set(SUBSCRIBER_EVENT_TYPES)`) before this module finished loading.
    //
    // 'workflow' targets are excluded — the legacy path never emitted workflow
    // HOOK targets (workflows dispatch via their own branch); the flag-off
    // processEvent still does, so including them here would double-dispatch.
    const [{ registerAllResolvers, resolveTargets }, { extractEntityId }, { getEventDefinition }] =
      await Promise.all([import('./resolvers'), import('./outbox-dispatch'), import('./catalogue')])
    registerAllResolvers()

    const domainEvent = {
      eventId: event.id,
      seq: 0n,
      type: event.type,
      entityType: getEventDefinition(event.type)?.entity ?? 'unknown',
      entityId: extractEntityId(event),
      actorType: event.actor.type === 'user' ? 'user' : 'service',
      actorId: event.actor.principalId,
      payload: event.data,
      context: { depth: 0 },
      schemaVersion: 1,
      occurredAt: new Date(event.timestamp),
    } as unknown as import('./envelope').DomainEvent

    // WO-18: the resolver registry is the single resolution path. next's
    // "move bell onto message.created / ticket.status_changed" work
    // (getMessageCreatedTargets / getTicketStatusChangedTargets) is wired into
    // the notification resolver's BELL routing, so it lands here too.
    //
    // bestEffort: this adapter's documented contract is graceful degradation (a
    // broken sink yields zero targets, never a throw). The relay is the caller
    // that wants strict all-or-retry semantics, and it calls resolveTargets
    // directly.
    const targets = await resolveTargets(domainEvent, { bestEffort: true })
    return targets.filter((t) => t.type !== 'workflow')
  } catch (error) {
    log.error({ err: error, event_type: event.type }, 'failed to resolve targets')
    return [] // Graceful degradation - don't crash event processing
  }
}

// WO-18: integration target resolution moved to resolvers/integration.resolver.ts
// (getIntegrationTargets / getCachedIntegrationMappings deleted here).

/**
 * Get email and in-app notification targets for subscribers.
 * Fetches subscribers once, then builds both email and notification targets.
 */
export async function getSubscriberTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  // A status change the team chose not to announce, or a comment that rides on
  // a status change's email: no follower hears of it, by email or in the app.
  // The incident flag works the same way (getStatusSubscriberTargets).
  if (
    (event.type === 'post.status_changed' || event.type === 'comment.created') &&
    event.data.notifySubscribers === false
  )
    return []
  // Followers hear of this move by their own notice (held, or one that took a
  // held move over); see domains/posts/post.status-hold.ts.
  if (event.type === 'post.status_changed' && event.data.followersToldSeparately) return []

  const postId = extractPostId(event)
  if (!postId) return []

  const notifEventType = getNotificationEventType(event.type)
  if (!notifEventType) return []

  const audience = await subscribersToTell(event, postId, notifEventType)
  if (audience.length === 0) return []

  // A comment posted with a status change: the status email and bell carry it,
  // so it is told here only to the followers they do not reach (someone who
  // turned status emails off but wants comments still hears it, once).
  let emailAudience = audience
  let bellAudience = audience
  if (event.type === 'comment.created' && event.data.postedWithStatusChange) {
    const reached = await statusChangeReach(event.actor, postId)
    emailAudience = audience.filter((s) => !reached.email.has(s.principalId))
    bellAudience = audience.filter((s) => !reached.inApp.has(s.principalId))
  }

  const targets: HookTarget[] = []

  // Email targets: further filter by global email preferences
  if (await isProductOn('feedback')) {
    targets.push(...(await buildEmailTargets(event, emailAudience, postId, context)))
  }

  // Notification targets: all non-actor subscribers get in-app notifications
  const notificationTarget =
    bellAudience.length > 0 ? await buildNotificationTarget(event, bellAudience, context) : null
  if (notificationTarget) {
    targets.push(notificationTarget)
  }

  return targets
}

/**
 * A post.status_changed event by `actor` on the post, shaped as the relay
 * rebuilds one (the actor known by principal only), for the questions below.
 */
function statusChangeEventFor(postId: PostId, actor: EventActor): EventData {
  return {
    id: 'status-change-reach',
    type: 'post.status_changed',
    timestamp: new Date().toISOString(),
    actor,
    data: { post: { id: postId }, previousStatus: '', newStatus: '' },
  } as unknown as EventData
}

/**
 * Who a status change by `actor` on the post reaches: by email (the status
 * email's recipients) and in the app (its bell's audience, less anyone whose
 * in-app preference turns status notices off, as the bell hook drops them).
 */
async function statusChangeReach(
  actor: EventActor,
  postId: PostId
): Promise<{ email: Set<string>; inApp: Set<string> }> {
  const event = statusChangeEventFor(postId, actor)
  const audience = await subscribersToTell(event, postId, 'status_change')
  const [recipients, prefsMap] = await Promise.all([
    statusEmailRecipientsOf(audience),
    batchGetNotificationPreferences(audience.map((s) => s.principalId)),
  ])
  return {
    email: new Set(recipients.map((r) => r.subscriber.principalId)),
    inApp: new Set(
      audience
        .filter((s) => {
          const prefs = prefsMap.get(s.principalId)
          return !prefs || shouldNotify(prefs, 'post_status_changed', 'inApp')
        })
        .map((s) => s.principalId)
    ),
  }
}

/**
 * The followers a post event may reach at all: the post's subscribers for
 * this kind of event, without the actor (nobody is told about their own
 * action), without anyone who can no longer view the post, and only the team
 * for a private comment. Empty for a test post or a test actor.
 */
async function subscribersToTell(
  event: EventData,
  postId: PostId,
  notifEventType: NotificationEventType
): Promise<Subscriber[]> {
  if (
    await isTestEvent({ entityId: postId, payload: event.data, actorId: event.actor.principalId })
  )
    return []

  // Fetch subscribers ONCE for both email and notification targets
  const subscribers = await getSubscribersForEvent(postId, notifEventType)
  log.debug(
    { count: subscribers.length, notif_event_type: notifEventType, post_id: postId },
    'found subscribers for event'
  )
  if (subscribers.length === 0) return []

  // Filter out the actor (don't notify yourself)
  let nonActorSubscribers = subscribers.filter(
    (subscriber) => !isActorSubscriber(subscriber, event.actor)
  )
  if (nonActorSubscribers.length === 0) return []

  // Audience filter: drop subscribers who no longer have view access to
  // the post (board audience changed, post was moderated, etc.). Without
  // this, a user who subscribed while the board was public keeps
  // receiving comment / status notifications — including post title and
  // comment preview in the email body — after the board flips to
  // team-only or segments. The in-app list-view redaction (round 2) only
  // catches reads; the email itself is the leak.
  nonActorSubscribers = await filterSubscribersByPostAudience(postId, nonActorSubscribers)
  if (nonActorSubscribers.length === 0) return []

  // For private comments, only notify team member subscribers
  if (event.type === 'comment.created' && event.data.comment.isPrivate) {
    nonActorSubscribers = await filterToTeamMembers(nonActorSubscribers)
  }
  return nonActorSubscribers
}

/**
 * The subscribers an email goes to, with the address it goes to: those whose
 * preferences allow this kind of email, who have an address to reach, and who
 * are not blocked (the email hook sends no automated email to a blocked
 * person, so they are dropped here too and a count of these is the number of
 * emails sent). The plan's email budget is not checked: it applies to
 * broadcasts, not to feedback emails.
 */
async function emailRecipientsOf(
  eventType: string,
  subscribers: Subscriber[]
): Promise<Array<{ subscriber: Subscriber; to: ContactEmail }>> {
  const notificationType = EVENT_TO_NOTIFICATION_TYPE[eventType]
  if (!notificationType || subscribers.length === 0) return []
  const ids = subscribers.map((s) => s.principalId as PrincipalId)
  // Batch get notification preferences (single query instead of N queries)
  const [prefsMap, blockedRows] = await Promise.all([
    batchGetNotificationPreferences(ids),
    db
      .select({ id: principal.id })
      .from(principal)
      .where(and(inArray(principal.id, ids), isNotNull(principal.blockedAt))),
  ])
  const blocked = new Set<string>(blockedRows.map((r) => r.id))

  // `Subscriber.email` is the IDENTITY field `isActorSubscriber` compares
  // against the actor, so it is read, never overwritten. The delivery address is
  // decided separately and may differ — a placeholder account reachable only
  // via its contact address is the case that motivates this. Both fields come
  // from the subscriber query, so this costs no extra round trip.
  return subscribers.flatMap((subscriber) => {
    // Filter by per-type x per-channel notification preferences
    if (blocked.has(subscriber.principalId)) return []
    const prefs = prefsMap.get(subscriber.principalId)
    if (!prefs || !shouldNotify(prefs, notificationType, 'email')) return []
    const to = contactRecipientFrom({
      accountEmail: subscriber.email,
      contactEmail: subscriber.contactEmail,
    })
    return to ? [{ subscriber, to }] : []
  })
}

/**
 * What a status change on these posts, made by `actorPrincipalId`, would
 * send: `emails` (one per follower per post) and `people` (each follower once,
 * however many of the posts they follow). The Change status dialog shows
 * people; each of them gets one email per post they follow. Writes nothing.
 */
export async function statusEmailFollowerSummary(
  postIds: readonly PostId[],
  actorPrincipalId: PrincipalId
): Promise<{ people: number; emails: number }> {
  const people = new Set<string>()
  let emails = 0
  // A few posts at a time: each reads subscribers, audience and preferences.
  for (let i = 0; i < postIds.length; i += 8) {
    const batch = await Promise.all(
      postIds.slice(i, i + 8).map((id) => statusEmailRecipientIds(id, actorPrincipalId))
    )
    for (const ids of batch) {
      emails += ids.length
      for (const id of ids) people.add(id)
    }
  }
  return { people: people.size, emails }
}

/**
 * Who a status change on this post, made by `actorPrincipalId`, would email:
 * one principal per email, through the same checks as the status email's
 * targets. Writes nothing.
 */
export async function statusEmailRecipientIds(
  postId: PostId,
  actorPrincipalId: PrincipalId
): Promise<PrincipalId[]> {
  const event = statusChangeEventFor(postId, { type: 'user', principalId: actorPrincipalId })
  const audience = await subscribersToTell(event, postId, 'status_change')
  return (await statusEmailRecipientsOf(audience)).map(
    (r) => r.subscriber.principalId as PrincipalId
  )
}

/**
 * The status email's recipients among these followers. None when the status
 * email is not sent at all: the Feedback product is off, or the workspace
 * turned the status update email off (the same switch the fan-out applies).
 */
async function statusEmailRecipientsOf(
  audience: Subscriber[]
): Promise<Array<{ subscriber: Subscriber; to: ContactEmail }>> {
  if (audience.length === 0) return []
  const [productOn, purposeOn] = await Promise.all([
    isProductOn('feedback'),
    isEmailPurposeOn(emailPurposeOfTarget('post.status_changed', {})),
  ])
  if (!productOn || !purposeOn) return []
  return emailRecipientsOf('post.status_changed', audience)
}

/**
 * The From a kind of email is sent from and its sender name, resolved once per
 * event and carried on every target for the email hook to re-check at send
 * time (see `checkedSender` in handlers/email.ts). Empty: the platform default
 * under the workspace name.
 */
async function surfaceSender(
  surface: 'feedback' | 'changelog' | 'status'
): Promise<{ from?: string; fromDisplayName?: string }> {
  const { resolveSender } = await import('@/lib/server/domains/channel-accounts/sender-resolver')
  const resolved = await resolveSender({ surface })
  if (!resolved) return {}
  return { from: resolved.from, fromDisplayName: resolved.senderName ?? undefined }
}

/**
 * Whether a product module is on. Email builders check this so a module that
 * is switched off sends nothing; in-app targets are not gated here. Fails open:
 * an unreadable setting must not drop the bell built next to the email.
 */
async function isProductOn(productId: ProductId): Promise<boolean> {
  try {
    const { getFeatureFlags } = await import('@/lib/server/domains/settings/settings.service')
    return isProductEnabled(await getFeatureFlags(), productId)
  } catch (err) {
    log.warn({ err, product_id: productId }, 'product flag read failed; treating module as on')
    return true
  }
}

/**
 * Build email hook targets from pre-filtered subscribers.
 */
async function buildEmailTargets(
  event: EventData,
  subscribers: Subscriber[],
  postId: PostId,
  context: HookContext
): Promise<HookTarget[]> {
  const eventConfig = await buildEmailEventConfig(event, hookOrigins(context))
  if (!eventConfig) return []

  const recipients = await emailRecipientsOf(event.type, subscribers)
  if (recipients.length === 0) return []

  // Batch generate unsubscribe tokens (single insert instead of N inserts)
  const [sender, tokenMap, postAuthorId] = await Promise.all([
    surfaceSender('feedback'),
    batchGenerateUnsubscribeTokens(
      recipients.map(({ subscriber }) => ({
        principalId: subscriber.principalId,
        postId,
        action: 'unsubscribe_post' as const,
      }))
    ),
    postAuthorOf(postId),
  ])

  return recipients.map(({ subscriber, to }) =>
    emailTarget(
      { principalId: subscriber.principalId, email: to },
      `${context.portalBaseUrl}/unsubscribe?token=${tokenMap.get(subscriber.principalId)}`,
      {
        workspaceName: context.workspaceName,
        logoUrl: context.logoUrl ?? undefined,
        preferencesUrl: `${context.portalBaseUrl}/settings/preferences`,
        ...eventConfig,
        ...sender,
        isPostAuthor: subscriber.principalId === postAuthorId,
      }
    )
  )
}

/**
 * Who wrote the post, so only they are told it is "your feedback". Read from
 * the post, not the subscription reason: a merged duplicate's author follows
 * the canonical post with reason 'author' without having written it.
 */
async function postAuthorOf(postId: PostId): Promise<PrincipalId | null> {
  const row = await db.query.posts.findFirst({
    where: eq(posts.id, postId),
    columns: { principalId: true },
  })
  return (row?.principalId as PrincipalId | undefined) ?? null
}

/**
 * Extract post ID from event data.
 */
function extractPostId(event: EventData): PostId | null {
  if ('post' in event.data) {
    return event.data.post.id as PostId
  }
  if ('duplicatePost' in event.data) {
    return event.data.duplicatePost.id as PostId
  }
  return null
}

/**
 * Check if subscriber is the actor (don't notify yourself).
 */
function isActorSubscriber(subscriber: Subscriber, actor: EventActor): boolean {
  // principalId is the primary match: it survives the DomainEvent round-trip
  // (the envelope carries actorId=principalId but not email/userId), so the
  // "don't notify yourself" filter works identically whether the event came
  // through the legacy full-actor path or the resolver registry. It is checked
  // for every actor type: a publish built from a principal id alone (a
  // changelog entry, its scheduled job) is a `service` actor that is still a
  // person who may be subscribed.
  if (actor.principalId && subscriber.principalId === actor.principalId) return true
  if (actor.type === 'service') return false
  return subscriber.userId === actor.userId || subscriber.email === actor.email
}

/**
 * Map system event types to notification preference-matrix type keys.
 * `buildEmailTargets` only ever sees `post.status_changed` and
 * `comment.created` (changelog/status/mention have their own paths below),
 * but the map is kept generic for clarity.
 */
const EVENT_TO_NOTIFICATION_TYPE: Record<string, string> = {
  'post.status_changed': 'post_status_changed',
  'comment.created': 'comment_created',
}

/**
 * Filter subscribers to only team members (admin/member roles).
 * Batch queries the principal table for efficiency.
 */
async function filterToTeamMembers(subscribers: Subscriber[]): Promise<Subscriber[]> {
  if (subscribers.length === 0) return []

  const principalIds = subscribers.map((s) => s.principalId)
  const principals = await db.query.principal.findMany({
    where: inArray(principal.id, principalIds as PrincipalId[]),
    columns: { id: true, role: true },
  })

  const teamPrincipalIds = new Set(principals.filter((p) => p.role !== 'user').map((p) => p.id))

  return subscribers.filter((s) => teamPrincipalIds.has(s.principalId as PrincipalId))
}

/**
 * Who did it, for a bell or an email that names them. Targets run on the event
 * the outbox relays, which keeps the actor's type and id but not their name
 * (to-legacy-event.ts), so a user actor's name is read from their principal.
 * A service actor (a workflow, an API key) is an automation.
 */
async function actorNameOf(actor: EventActor, fallback: string): Promise<string> {
  if (actor.displayName) return actor.displayName
  if (actor.type === 'service') return 'An automation'
  if (!actor.principalId) return fallback
  const [row] = await db
    .select({ displayName: principal.displayName })
    .from(principal)
    .where(eq(principal.id, actor.principalId as PrincipalId))
    .limit(1)
  return row?.displayName?.trim() || fallback
}

/**
 * Check if actor is a team member (non-user role).
 */
async function isActorTeamMember(actor: EventActor): Promise<boolean> {
  // Service principals: resolve by principalId directly
  if (actor.principalId) {
    const record = await db.query.principal.findFirst({
      where: eq(principal.id, actor.principalId as PrincipalId),
      columns: { role: true },
    })
    return record?.role !== 'user'
  }
  if (!actor.userId) return false
  const record = await db.query.principal.findFirst({
    where: eq(principal.userId, actor.userId as UserId),
    columns: { role: true },
  })
  return record?.role !== 'user'
}

/**
 * Build a post URL from base URL and post reference.
 */
function buildPostUrl(origins: SectionOrigins, post: { boardSlug: string; id: string }): string {
  return sectionUrl('feedback', `/b/${post.boardSlug}/posts/${post.id}`, origins)
}

/**
 * Resolve a display name for a comment author.
 */
function resolveCommenterName(comment: { authorName?: string; authorEmail?: string }): string {
  return comment.authorName || comment.authorEmail?.split('@')[0] || 'Someone'
}

/**
 * The commenter's name in the subscriber email and bell: the name the post
 * page shows. The event keeps the author's own name for integrators, so a
 * comment an API key wrote is renamed here to the support team (or a personal
 * key's creator), never the key's name.
 */
async function feedbackCommenterName(
  actor: EventActor,
  comment: { authorName?: string; authorEmail?: string }
): Promise<string> {
  const keyAuthor = actor.principalId
    ? (await loadApiKeyFeedbackAuthors([actor.principalId as PrincipalId])).get(
        actor.principalId as PrincipalId
      )
    : undefined
  if (keyAuthor) return keyAuthor.displayName || 'Someone'
  return resolveCommenterName(comment)
}

/** The comment posted with a status change, for its email and bell. */
function statusCommentConfig(
  comment: EventStatusChangeComment | undefined
): Record<string, unknown> {
  if (!comment) return {}
  return {
    commentId: comment.id,
    commenterName: comment.authorName,
    commentPreview: comment.excerpt,
  }
}

/**
 * Build event-specific email config.
 */
async function buildEmailEventConfig(
  event: EventData,
  origins: SectionOrigins
): Promise<Record<string, unknown> | null> {
  if (event.type === 'post.status_changed') {
    const { post, previousStatus, newStatus, comment } = event.data
    return {
      postTitle: post.title,
      postUrl: buildPostUrl(origins, post),
      previousStatus,
      newStatus,
      ...statusCommentConfig(comment),
      // The comment's files, read from it: the event names only its text.
      ...(comment
        ? fileLinksConfig(await commentFileLinksForEmail(comment.id as PostCommentId, origins))
        : {}),
    }
  }

  if (event.type === 'comment.created') {
    const { comment, post } = event.data
    return {
      postTitle: post.title,
      postUrl: `${buildPostUrl(origins, post)}#comment-${comment.id}`,
      commenterName: await feedbackCommenterName(event.actor, comment),
      commentPreview: truncate(commentPlainText(comment), 200),
      isTeamMember: await isActorTeamMember(event.actor),
      ...fileLinksConfig(emailFileLinks(comment.attachments, origins)),
    }
  }

  return null
}

/**
 * Build a single in-app notification target from pre-filtered subscribers.
 */
async function buildNotificationTarget(
  event: EventData,
  subscribers: Subscriber[],
  context: HookContext
): Promise<HookTarget | null> {
  const config = await buildNotificationConfig(event, hookOrigins(context))
  if (!config) return null

  return {
    type: 'notification',
    target: {
      principalIds: subscribers.map((s) => s.principalId),
    },
    config,
  }
}

/**
 * Build notification-specific config from event.
 */
async function buildNotificationConfig(
  event: EventData,
  origins: SectionOrigins
): Promise<Record<string, unknown> | null> {
  if (event.type === 'post.status_changed') {
    const { post, previousStatus, newStatus, comment } = event.data
    return {
      postId: post.id,
      postTitle: post.title,
      boardSlug: post.boardSlug,
      postUrl: buildPostUrl(origins, post),
      previousStatus,
      newStatus,
      ...statusCommentConfig(comment),
    }
  }

  if (event.type === 'comment.created') {
    const { comment, post } = event.data
    return {
      postId: post.id,
      postTitle: post.title,
      boardSlug: post.boardSlug,
      postUrl: `${buildPostUrl(origins, post)}#comment-${comment.id}`,
      commentId: comment.id,
      commenterName: await feedbackCommenterName(event.actor, comment),
      commentPreview: truncate(commentPlainText(comment), 200),
      isTeamMember: await isActorTeamMember(event.actor),
    }
  }

  return null
}

// ============================================================================
// Mention Targets
// ============================================================================

/**
 * The mentioning principal's current display name, or the actor's name when
 * the event still carries one (an in-process emission). Null when neither is
 * known; the bell and the email then fall back to their own wording.
 */
async function mentionerNameOf(
  mentioningPrincipalId: string | undefined,
  actor: EventActor
): Promise<string | null> {
  if (mentioningPrincipalId) {
    // An API key mentions as the support team (or a personal key's creator),
    // the name the post page shows for what it wrote.
    const keyAuthor = (await loadApiKeyFeedbackAuthors([mentioningPrincipalId as PrincipalId])).get(
      mentioningPrincipalId as PrincipalId
    )
    if (keyAuthor) return keyAuthor.displayName?.trim() || null
    const [row] = await db
      .select({ displayName: principal.displayName, userName: user.name })
      .from(principal)
      .leftJoin(user, eq(user.id, principal.userId))
      .where(eq(principal.id, mentioningPrincipalId as PrincipalId))
      .limit(1)
    const name = row?.displayName?.trim() || row?.userName?.trim()
    if (name) return name
  }
  // A relayed service actor's displayName is the event source ('api', 'mcp'),
  // not a name, so only a user actor's name is used.
  return (actor.type === 'user' && actor.displayName?.trim()) || null
}

/** Principal roles that are eligible to receive mention notifications */
const MENTION_ELIGIBLE_ROLES = new Set(['admin', 'member', 'user'])

/**
 * Resolve hook targets for a `post.mentioned` or `comment.mentioned` event.
 *
 * The event payload carries a single `mentionedPrincipalId`. We look up that
 * principal (left-joined to user for email), apply defensive type/role
 * filtering so anonymous and service principals never get notified, and
 * return:
 *  - one notification target (always, when the principal exists and is eligible)
 *  - one email target (only when the joined user has a non-null email)
 *
 * A comment mention is its own preference ("Mentioned in a comment"), links to
 * the comment, and for a private comment reaches teammates only.
 */
export async function getMentionTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'post.mentioned' && event.type !== 'comment.mentioned') return []
  const comment = event.type === 'comment.mentioned' ? event.data : null
  const preference = comment ? 'comment_mentioned' : 'post_mentioned'
  if (
    await isTestEvent({
      entityId: event.data.postId,
      payload: event.data,
      actorId: event.actor.principalId,
    })
  )
    return []

  const { mentionedPrincipalId, postTitle } = event.data
  const postUrl = comment
    ? `${event.data.postUrl}#comment-${comment.commentId}`
    : event.data.postUrl
  if (!mentionedPrincipalId) return []
  // The event fires for a self-mention (webhooks see it); nobody is told
  // about their own mention.
  if (mentionedPrincipalId === event.data.mentioningPrincipalId) return []

  const rows = await db
    .select({
      id: principal.id,
      type: principal.type,
      role: principal.role,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(eq(principal.id, mentionedPrincipalId as PrincipalId))
    .limit(1)

  const row = rows[0]
  if (!row) return []

  // Defensive: only human-user principals with an eligible role get mention notifications.
  // Anonymous principals don't have a stable inbox to deliver to; service principals
  // are integrations/API keys, not humans. The role check is belt-and-suspenders for
  // the same reason.
  if (row.type !== 'user' || !MENTION_ELIGIBLE_ROLES.has(row.role)) return []
  // A private comment is team-only: a portal user never hears of it.
  if (comment?.isPrivate && !isTeamMember(row.role)) return []

  // Audience filter: the mentioned principal must be able to see the
  // post under its board's current audience. Without this, an admin can
  // @-mention a portal user from a team-only post and that user gets
  // an email with the team-only post title in the subject.
  const postIdForCheck = event.data.postId as PostId
  const allowedIds = await filterSubscribersByPostAudience(postIdForCheck, [
    {
      principalId: row.id as PrincipalId,
      // The remaining fields don't matter for the audience check —
      // canViewPost only reads role + principalType + segmentIds.
      userId: '',
      email: row.email ?? '',
      contactEmail: null,
      name: null,
      reason: 'manual',
      notifyComments: false,
      notifyStatusChanges: false,
    },
  ])
  if (allowedIds.length === 0) return []

  // Who mentioned them, for the bell and the email. The event the outbox
  // relays keeps the actor's type and id but not their name
  // (to-legacy-event.ts), so it is read from the mentioning principal.
  const mentionerName = await mentionerNameOf(event.data.mentioningPrincipalId, event.actor)

  const targets: HookTarget[] = []

  targets.push({
    type: 'notification',
    target: { principalIds: [row.id as PrincipalId] },
    config: {
      postId: event.data.postId,
      postTitle,
      postUrl,
      eventType: event.type,
      mentionerName,
      ...(comment ? { commentId: comment.commentId } : {}),
    },
  })

  const mentionTo = contactRecipientFrom({
    accountEmail: row.email,
    contactEmail: row.contactEmail,
  })
  if (mentionTo && (await isProductOn('feedback'))) {
    // Honour the per-type x per-channel preference matrix (this subsumes the
    // global emailMuted kill switch). Without this, a user who hit
    // unsubscribe-all (which sets emailMuted=true) would still get direct
    // mention emails because the mention path doesn't go through the
    // subscriber filter that runs shouldNotify.
    const prefsMap = await batchGetNotificationPreferences([row.id as PrincipalId])
    const prefs = prefsMap.get(row.id as PrincipalId)
    if (!prefs || shouldNotify(prefs, preference, 'email')) {
      const [sender, tokenMap] = await Promise.all([
        surfaceSender('feedback'),
        batchGenerateUnsubscribeTokens([
          {
            principalId: row.id as PrincipalId,
            postId: event.data.postId as PostId,
            action: 'unsubscribe_all',
          },
        ]),
      ])
      const token = tokenMap.get(row.id as PrincipalId)
      // The files of the post or comment the mention is in; a private
      // comment's only for a teammate.
      const origins = hookOrigins(context)
      const fileLinks = comment
        ? await commentFileLinksForEmail(comment.commentId as PostCommentId, origins, {
            includePrivate: isTeamMember(row.role),
          })
        : await postFileLinksForEmail(event.data.postId as PostId, origins)
      targets.push(
        emailTarget(
          { principalId: row.id as PrincipalId, email: mentionTo },
          token ? `${context.portalBaseUrl}/unsubscribe?token=${token}` : '',
          {
            postTitle,
            postUrl,
            workspaceName: context.workspaceName,
            logoUrl: context.logoUrl ?? undefined,
            preferencesUrl: `${context.portalBaseUrl}/settings/preferences`,
            eventType: event.type,
            mentionerName,
            ...fileLinksConfig(fileLinks),
            ...sender,
          }
        )
      )
    }
  }

  return targets
}

// ============================================================================
// Moderation Decision Targets
// ============================================================================

/** The backlog window for decision emails; see MODERATION_DECISION_EMAIL_MAX_AGE_DAYS. */
export const MODERATION_DECISION_EMAIL_MAX_AGE_MS =
  MODERATION_DECISION_EMAIL_MAX_AGE_DAYS * 24 * 60 * 60 * 1000

/**
 * Whether the decision is recent enough to email about: the item was submitted
 * no more than {@link MODERATION_DECISION_EMAIL_MAX_AGE_MS} before the decision.
 * A decision recorded without a submission time is not.
 */
function isRecentModerationDecision(submittedAt: string | undefined, decidedAt: string): boolean {
  const submitted = submittedAt ? Date.parse(submittedAt) : NaN
  const decided = Date.parse(decidedAt)
  if (Number.isNaN(submitted) || Number.isNaN(decided)) return false
  return decided - submitted <= MODERATION_DECISION_EMAIL_MAX_AGE_MS
}

/**
 * The workspace switch for moderation decision emails (Settings > Moderation),
 * read fresh so turning it off holds for a queue cleared straight after. On
 * unless explicitly off; a workspace with no settings row yet keeps the
 * default. Any other read failure throws, so the delivery retries rather than
 * emailing a workspace that turned these emails off.
 */
async function moderationDecisionEmailsEnabled(): Promise<boolean> {
  const { getPortalConfig } = await import('@/lib/server/domains/settings/settings.service')
  try {
    const config = await getPortalConfig('fresh')
    return config.moderationDefault?.emailDecisions !== false
  } catch (err) {
    if (err instanceof NotFoundError && err.code === 'SETTINGS_NOT_FOUND') return true
    throw err
  }
}

/**
 * Resolve hook targets for the team's decision on a held post or comment
 * (`post.approved`, `post.rejected`, `comment.approved`, `comment.rejected`):
 * one bell and, under their preferences, one email to the item's author.
 *
 * Nobody else hears about it, and the author does not when they moderated
 * their own item, when they are not a signed-in person (an anonymous author
 * has no inbox, and a deleted account has none either), when they are
 * blocked (no bell either: the email handler already sends them no email),
 * when it is test feedback, or when they can no longer see the item where it
 * was. An approved
 * item links to where it now shows; a rejected one is gone, so its notice
 * links nowhere. The moderator's reason never travels.
 *
 * The email (not the bell) is also skipped when the workspace turned these
 * emails off, or when the item was submitted more than
 * {@link MODERATION_DECISION_EMAIL_MAX_AGE_MS} before the decision.
 */
export async function getModerationDecisionTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  const type: string = event.type
  if (!isModerationDecisionEventType(type)) return []
  const data = event.data as unknown as ModerationDecisionPayload
  const authorId = data.authorPrincipalId as PrincipalId | null
  // No author left: none recorded, or a deleted account's placeholder.
  if (!authorId || authorId === DELETED_USER_PRINCIPAL_ID) return []
  // A teammate moderating their own item: the session principal, or the person
  // behind the API key that made the call.
  if (authorId === event.actor.principalId || authorId === data.moderatorPrincipalId) return []
  if (
    await isTestEvent({
      entityId: data.commentId ?? data.postId,
      payload: data,
      actorId: event.actor.principalId,
    })
  )
    return []

  const [row] = await db
    .select({
      id: principal.id,
      type: principal.type,
      role: principal.role,
      blockedAt: principal.blockedAt,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(eq(principal.id, authorId))
    .limit(1)
  if (!row || row.type !== 'user' || isBlockedCustomer(row)) return []

  const [item, decision] = type.split('.') as ['post' | 'comment', 'approved' | 'rejected']
  const approved = decision === 'approved'
  const postId = data.postId as PostId

  // Only an author who can still see the item where it was hears about it:
  // an approved item for its link, a rejected one because the notice names
  // its post. A rejected post is gone but still pending, so it is checked as
  // the held post its author could see.
  {
    const allowed = await filterSubscribersByPostAudience(
      postId,
      [
        {
          principalId: authorId,
          userId: '',
          email: row.email ?? '',
          contactEmail: null,
          name: null,
          reason: 'manual',
          notifyComments: false,
          notifyStatusChanges: false,
        },
      ],
      { includeDeletedPost: !approved && item === 'post' }
    )
    if (allowed.length === 0) return []
  }

  const postUrl = approved
    ? `${buildPostUrl(hookOrigins(context), { boardSlug: data.boardSlug, id: data.postId })}${
        data.commentId ? `#comment-${data.commentId}` : ''
      }`
    : undefined
  const notice = { postTitle: data.postTitle, decision, item }

  const targets: HookTarget[] = [
    {
      type: 'notification',
      target: { principalIds: [authorId] },
      config: {
        ...notice,
        ...(approved
          ? { postId, boardSlug: data.boardSlug, postUrl, commentId: data.commentId }
          : {}),
      },
    },
  ]

  const to = contactRecipientFrom({ accountEmail: row.email, contactEmail: row.contactEmail })
  if (!to) return targets
  if (!(await isProductOn('feedback'))) return targets
  if (!isRecentModerationDecision(data.submittedAt, event.timestamp)) return targets
  if (!(await moderationDecisionEmailsEnabled())) return targets
  const prefs = (await batchGetNotificationPreferences([authorId])).get(authorId)
  if (prefs && !shouldNotify(prefs, 'post_moderated', 'email')) return targets

  const [sender, tokenMap] = await Promise.all([
    surfaceSender('feedback'),
    batchGenerateUnsubscribeTokens([{ principalId: authorId, postId, action: 'unsubscribe_all' }]),
  ])
  const token = tokenMap.get(authorId)
  targets.push(
    emailTarget(
      { principalId: authorId, email: to },
      token ? `${context.portalBaseUrl}/unsubscribe?token=${token}` : '',
      {
        ...notice,
        ...(postUrl ? { postUrl } : {}),
        workspaceName: context.workspaceName,
        logoUrl: context.logoUrl ?? undefined,
        preferencesUrl: `${context.portalBaseUrl}/settings/preferences`,
        ...sender,
      }
    )
  )
  return targets
}

// ============================================================================
// Support-Inbox Assignment + Hand-off Targets (WO-3 slice 1)
// ============================================================================

/**
 * The candidates who may hear about a conversation: the teammates whose own
 * scope holds it now (recipient-scope.ts). `facts` is its owner and team when
 * the builder has just read them, so the row is not read twice.
 */
function conversationRecipients(
  id: string,
  candidates: readonly Candidate[],
  facts?: ScopedRow
): Promise<PrincipalId[]> {
  return inScopeRecipients({ kind: 'conversation', id: id as ConversationId, facts }, candidates)
}

/**
 * Notification target for `conversation.assigned`: the newly-assigned agent
 * AND, when the conversation's team assignment changed, that team's members
 * — one combined target (never split recipients across multiple notification
 * targets; idempotency depends on a single target per event), mirroring
 * `getTicketAssignedTargets` below. An assignment can move the agent and/or
 * the team independently (conversation.service's assignTeam can touch
 * `assignedTeamId` while leaving the agent untouched, and vice versa), so
 * each side only contributes recipients when IT actually changed.
 * `buildNotifications` (events/handlers/notification.ts) tells the two
 * recipient kinds apart by comparing each principal against
 * `assignedAgentPrincipalId` in config, so the direct assignee gets "you were
 * assigned" while their teammates get the team-assignment copy. Exported
 * (like `webhookSubscriptionMatches`) so it's unit-testable without driving
 * the whole getHookTargets pipeline.
 */
export async function getConversationAssignedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'conversation.assigned') return null
  const {
    conversation,
    assignedAgentPrincipalId,
    previousAgentPrincipalId,
    assignedTeamId,
    previousTeamId,
  } = event.data

  const directAssignee: PrincipalId | null =
    assignedAgentPrincipalId &&
    assignedAgentPrincipalId !== previousAgentPrincipalId &&
    assignedAgentPrincipalId !== event.actor.principalId
      ? (assignedAgentPrincipalId as PrincipalId)
      : null

  const recipients = new Set<PrincipalId>()
  if (directAssignee) recipients.add(directAssignee)

  if (assignedTeamId && assignedTeamId !== previousTeamId) {
    const { listTeamMemberPrincipalIds } = await import('@/lib/server/domains/teams')
    const memberIds = await listTeamMemberPrincipalIds(assignedTeamId as TeamId)
    for (const id of memberIds) {
      if (id !== event.actor.principalId) recipients.add(id)
    }
  }

  // Each recipient's own scope, against where the conversation is now.
  const inScope = await conversationRecipients(conversation.id, [...recipients])
  if (inScope.length === 0) return null
  return {
    type: 'notification',
    target: { principalIds: inScope },
    config: {
      conversationId: conversation.id,
      // Named only while they are a recipient (their copy says "you were assigned").
      assignedAgentPrincipalId:
        directAssignee && inScope.includes(directAssignee) ? directAssignee : null,
    },
  }
}

/**
 * Notification target for `ticket.assigned`: the newly-assigned teammate AND,
 * when the ticket's team assignment changed, that team's members — one
 * combined target (never split recipients across multiple notification
 * targets; idempotency depends on a single target per event).
 * `buildNotifications` (events/handlers/notification.ts) tells the two
 * recipient kinds apart by comparing each principal against
 * `assignedPrincipalId` in config, so the direct assignee gets "you were
 * assigned" while their teammates get the team-assignment copy.
 */
/**
 * The two recipient kinds of a `ticket.assigned` event: the direct assignee
 * (only when the agent actually changed and isn't the actor) and the members of
 * a newly-assigned team (actor-excluded), each kept only while their own scope
 * holds the ticket. Shared by the bell builder above and
 * the email builder below so the recipient rule lives in ONE place — the bell
 * derives per-recipient copy by comparing against `assignedPrincipalId`, the
 * email bakes a per-target `kind`, but both start from this same set.
 */
async function computeTicketAssignmentRecipients(
  ticketId: TicketId,
  data: {
    assignedPrincipalId: string | null
    previousPrincipalId: string | null
    assignedTeamId: string | null
    previousTeamId: string | null
  },
  actorPrincipalId: string | undefined
): Promise<{ directAssignee: PrincipalId | null; teamMemberIds: PrincipalId[] }> {
  const directAssignee: PrincipalId | null =
    data.assignedPrincipalId &&
    data.assignedPrincipalId !== data.previousPrincipalId &&
    data.assignedPrincipalId !== actorPrincipalId
      ? (data.assignedPrincipalId as PrincipalId)
      : null

  let teamMemberIds: PrincipalId[] = []
  if (data.assignedTeamId && data.assignedTeamId !== data.previousTeamId) {
    const { listTeamMemberPrincipalIds } = await import('@/lib/server/domains/teams')
    const memberIds = await listTeamMemberPrincipalIds(data.assignedTeamId as TeamId)
    teamMemberIds = memberIds.filter((id) => id !== actorPrincipalId)
  }
  // Each recipient's own scope, against where the ticket is now.
  const inScope = new Set(
    await inScopeRecipients({ kind: 'ticket', id: ticketId }, [
      ...(directAssignee ? [directAssignee] : []),
      ...teamMemberIds,
    ])
  )
  return {
    directAssignee: directAssignee && inScope.has(directAssignee) ? directAssignee : null,
    teamMemberIds: teamMemberIds.filter((id) => inScope.has(id)),
  }
}

export async function getTicketAssignedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'ticket.assigned') return null
  const { ticket, assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId } =
    event.data

  const { directAssignee, teamMemberIds } = await computeTicketAssignmentRecipients(
    ticket.id as TicketId,
    { assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId },
    event.actor.principalId
  )

  const recipients = new Set<PrincipalId>()
  if (directAssignee) recipients.add(directAssignee)
  for (const id of teamMemberIds) recipients.add(id)

  if (recipients.size === 0) return null
  return {
    type: 'notification',
    target: { principalIds: [...recipients] },
    config: { ticketId: ticket.id, assignedPrincipalId: directAssignee },
  }
}

/**
 * Notification target for `assistant.handed_off`. The payload carries only
 * `{ conversationId, reason }`, so this re-reads the conversation for its
 * current team assignment — the assigned team's members when one is set,
 * else every admin/member principal (the whole agent team), each kept only
 * while their own scope holds the conversation. The actor (Quackback AI's service
 * principal) is always excluded.
 */
export async function getAssistantHandedOffTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'assistant.handed_off') return null
  const { conversationId, reason } = event.data

  const [conv] = await db
    .select({
      assigneePrincipalId: currentOwnerSql(conversations.assignedAgentPrincipalId),
      teamId: conversations.assignedTeamId,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId as ConversationId))
    .limit(1)

  let recipientIds: PrincipalId[]
  if (conv?.teamId) {
    const { listTeamMemberPrincipalIds } = await import('@/lib/server/domains/teams')
    recipientIds = await listTeamMemberPrincipalIds(conv.teamId as TeamId)
  } else {
    const { listAssignableTeammates } = await import('@/lib/server/domains/teams')
    recipientIds = (await listAssignableTeammates()).map((t) => t.principalId as PrincipalId)
  }

  const filtered = await conversationRecipients(
    conversationId,
    recipientIds.filter((id) => id !== event.actor.principalId),
    conv
  )
  if (filtered.length === 0) return null
  return {
    type: 'notification',
    target: { principalIds: filtered },
    config: { conversationId, reason },
  }
}

/**
 * Notification target for `post.owner_assigned`: the newly-assigned owner,
 * excluding the actor (never self-notify — a teammate assigning a post to
 * themselves gets no bell). The payload is self-contained, so this trusts it
 * outright — no DB round-trip, mirroring `getConversationNoteMentionedTargets`
 * below. Exported for direct unit testing.
 */
export function getPostOwnerAssignedTargets(event: EventData): HookTarget | null {
  if (event.type !== 'post.owner_assigned') return null
  const { postId, postTitle, boardSlug, postUrl, ownerPrincipalId } = event.data
  if (ownerPrincipalId === event.actor.principalId) return null
  return {
    type: 'notification',
    target: { principalIds: [ownerPrincipalId as PrincipalId] },
    config: { postId: postId as PostId, postTitle, boardSlug, postUrl },
  }
}

/**
 * The mentioned teammates whose own scope still holds the note's thread: its
 * conversation, or its ticket for a note on a ticket's own thread.
 */
function noteMentionRecipients(data: {
  conversationId?: string
  ticketId?: string
  mentionedPrincipalIds: string[]
}): Promise<PrincipalId[]> {
  const candidates = data.mentionedPrincipalIds as PrincipalId[]
  if (data.ticketId) {
    return inScopeRecipients({ kind: 'ticket', id: data.ticketId as TicketId }, candidates)
  }
  if (data.conversationId) return conversationRecipients(data.conversationId, candidates)
  return Promise.resolve([])
}

/**
 * Notification target for `conversation.note_mentioned` (WO-3 slice 3):
 * `mentionedPrincipalIds` is already eligibility-filtered (team-only, in
 * scope) and author-excluded by the emit site (sync-conversation-mentions.ts).
 * The scope check runs again here, against where the conversation (or ticket)
 * is when the notice goes out, so a mention of a teammate it has since moved
 * away from stays silent. Exported (like its siblings) for direct unit testing.
 */
export async function getConversationNoteMentionedTargets(
  event: EventData
): Promise<HookTarget | null> {
  if (event.type !== 'conversation.note_mentioned') return null
  const { conversationId, ticketId, conversationMessageId, authorName, preview } = event.data
  const recipients = await noteMentionRecipients(event.data)
  if (recipients.length === 0) return null
  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: ticketId
      ? { ticketId, conversationMessageId, authorName, preview }
      : { conversationId, conversationMessageId, authorName, preview },
  }
}

/**
 * Email targets for `conversation.note_mentioned` — one per mentioned teammate
 * who has a reachable address and allows `chat_mention` mail.
 *
 * A mention is a direct ask, so it is the one internal-note event that reaches
 * a teammate who is not looking at the inbox. The recipient set is the payload
 * cut to each teammate's current scope, as the bell above does: the emit site
 * has already narrowed it to teammates and dropped the author, so a
 * self-mention never mails itself. `resolveEligibleRecipients` supplies both
 * remaining gates — an address to send to, and the per-type x per-channel
 * preference (which subsumes the global emailMuted kill switch), so muting the
 * mention row on the notification-preferences surface silences this mail while
 * leaving the bell alone.
 *
 * The CTA is the admin inbox, never the portal: the note body is internal and
 * its audience is agents.
 */
export async function getConversationNoteMentionedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'conversation.note_mentioned') return []
  const { conversationId, ticketId, authorName, preview } = event.data
  const itemId = ticketId ?? conversationId
  if (!itemId) return []
  const inScope = await noteMentionRecipients(event.data)
  if (inScope.length === 0) return []

  const { recipients, emailMap } = await resolveEligibleRecipients(inScope, 'chat_mention')
  if (recipients.length === 0) return []

  const config = {
    workspaceName: context.workspaceName,
    ...(ticketId ? { ticketId } : { conversationId }),
    authorName,
    preview,
    ctaUrl: inboxUrl(context.portalBaseUrl, itemId),
    logoUrl: context.logoUrl ?? undefined,
    preferencesUrl: `${context.portalBaseUrl}/settings/preferences`,
  } satisfies NoteMentionEmailConfig

  return recipients.map((id) =>
    emailTarget({ principalId: id, email: emailMap.get(id)! }, '', { ...config })
  )
}

/**
 * Notification target for `ticket.status_changed` (WO-3 slice 4, extended
 * for watchers): the requester ∪ the ticket's watchers, in ONE combined
 * target (single-target invariant, see getTicketAssignedTargets). Fires only
 * when the new stage is non-null and differs from the previous stage (a
 * same-stage or null-stage move stays silent for EVERYONE — the requester
 * must never see internal status names, and agent watchers get stage moves,
 * not churn) — plus the one deliberate exception: a fresh crossing INTO
 * `closed` via a null-stage status ("Won't do", "Duplicate") fires with the
 * generic label 'Closed', so the requester is never left at a silent dead
 * end (the internal status name still never leaks). Watchers are
 * actor-excluded.
 *
 * STOP-WATCHING HONORED (B18): the requester is reached THROUGH the
 * subscription row like any other watcher — it is no longer added
 * unconditionally. `getTicketNotifiableWatchers` returns the requester
 * exactly when their row exists and is unmuted (they are auto-subscribed at
 * ticket creation with reason 'requester'), so deleting the row via the
 * portal's "Stop watching" toggle quiets this bell; a later requester reply
 * re-subscribes them (appendRequesterReply's re-opt-in rule). The
 * `requesterPrincipalId` carried in config is NOT a recipient hint — it only
 * routes the bell's deep link (portal thread vs admin inbox) in the
 * notification handler. Stage labels are resolved HERE, not carried in the
 * payload, so a later workspace label edit doesn't retroactively change
 * historical event data.
 */
/**
 * Active watchers to notify for a ticket event, actor-excluded: team-member
 * watchers plus the ticket's requester while they still watch; any other
 * watcher is not a recipient. `agentsOnly` narrows to team-member watchers
 * (internal-note recipients). Dynamic import avoids a static cycle through the
 * tickets domain.
 */
async function actorExcludedTicketWatchers(
  ticketId: TicketId,
  actorPrincipalId: string | undefined,
  opts?: { agentsOnly?: boolean; requesterPrincipalId?: string | null }
): Promise<PrincipalId[]> {
  const { getTicketNotifiableWatchers, getTicketAgentWatchersForEvent } =
    await import('@/lib/server/domains/tickets/ticket-subscription.service')
  const watchers = opts?.agentsOnly
    ? await getTicketAgentWatchersForEvent(ticketId)
    : await getTicketNotifiableWatchers(
        ticketId,
        (opts?.requesterPrincipalId as PrincipalId | null | undefined) ?? null,
        // The customers the ticket is shared with get its bells too.
        { withParticipants: true }
      )
  return watchers.filter((id) => id !== actorPrincipalId)
}

/**
 * The customers among a ticket's watchers: the requester and anyone the ticket
 * was shared with, never a teammate or a service principal. Their bells and
 * emails take the customer view (portal links, public stage labels, the
 * customer email copy); everyone else is on the team.
 */
async function customersAmong(ids: readonly PrincipalId[]): Promise<Set<PrincipalId>> {
  if (ids.length === 0) return new Set()
  const rows = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(principal)
    .where(inArray(principal.id, [...ids]))
  return new Set(
    rows
      .filter((r) => r.type !== 'service' && !(r.type === 'user' && isTeamMember(r.role)))
      .map((r) => r.id as PrincipalId)
  )
}

export async function getTicketStatusChangedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'ticket.status_changed') return null
  const { ticket, previousStatus, newStatus, stage, previousStage, requesterPrincipalId, title } =
    event.data
  // The generic-close exception to the null-stage silence (see the doc): a
  // fresh crossing into `closed` whose status projects no public stage still
  // tells the customer the ticket was closed — as 'Closed', never the
  // internal status name. Every other same-stage/null-stage move stays silent.
  const genericClose = !stage && newStatus === 'closed' && previousStatus !== 'closed'
  if ((!stage || stage === previousStage) && !genericClose) return null

  // The requester rides the subscription row (B18): present + unmuted ⇔ in
  // this watcher set already, so "Stop watching" quiets the bell.
  const recipients = new Set<PrincipalId>(
    await actorExcludedTicketWatchers(ticket.id as TicketId, event.actor.principalId, {
      requesterPrincipalId: requesterPrincipalId as string | undefined,
    })
  )
  if (recipients.size === 0) return null

  const { getStageLabels } = await import('@/lib/server/domains/settings/settings.tickets')
  const stageLabels = await getStageLabels()
  const stageLabel = stage ? (stageLabels[stage as keyof typeof stageLabels] ?? stage) : 'Closed'
  const previousStageLabel = previousStage
    ? (stageLabels[previousStage as keyof typeof stageLabels] ?? previousStage)
    : null

  return {
    type: 'notification',
    target: { principalIds: [...recipients] },
    config: {
      ticketId: ticket.id,
      // The requester's row deep-links into the pair's conversation thread
      // (the converged Messages surface — no standalone ticket page).
      conversationId: await pairConversationId(ticket.id as TicketId),
      title,
      stageLabel,
      previousStageLabel,
      // The English 'Closed' above is the stored wording; the flag lets the bell
      // word a close that has no public stage in the reader's language.
      ...(stage ? {} : { closedGeneric: true }),
      requesterPrincipalId: (requesterPrincipalId as string | undefined) ?? null,
      // The requester and anyone the ticket was shared with get the portal
      // thread; teammates the admin inbox.
      portalPrincipalIds: [...(await customersAmong([...recipients]))],
    },
  }
}

/**
 * Notification target for `ticket.replied`: the ticket's team-member watchers
 * plus the requester while they watch (ticket_subscriptions; the service
 * already drops active mutes) minus the actor, in ONE combined target. An
 * agent reply bells the requester-as-watcher plus agent watchers; a requester
 * reply bells agent watchers (the requester is the actor, excluded).
 */
export async function getTicketRepliedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'ticket.replied') return null
  const { ticket, content, senderType, title, authorName, requesterPrincipalId, messageId } =
    event.data

  const recipients = await actorExcludedTicketWatchers(
    ticket.id as TicketId,
    event.actor.principalId,
    { requesterPrincipalId }
  )
  if (recipients.length === 0) return null
  // The event carries the name integrators see. The requester's bell names an
  // agent reply's author as their thread does (an API key shows as the team).
  const requesterAuthorName =
    senderType === 'agent' &&
    requesterPrincipalId &&
    recipients.includes(requesterPrincipalId as PrincipalId)
      ? await (
          await import('@/lib/server/domains/tickets/ticket-reply-email')
        ).replyAuthorNameForRequester(messageId as ConversationMessageId, authorName)
      : undefined

  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: {
      ticketId: ticket.id,
      // The requester's row deep-links into the pair's conversation thread
      // (the converged Messages surface — no standalone ticket page).
      conversationId: await pairConversationId(ticket.id as TicketId),
      title,
      authorName: authorName ?? (senderType === 'visitor' ? 'The requester' : 'A teammate'),
      ...(requesterAuthorName && requesterAuthorName !== authorName ? { requesterAuthorName } : {}),
      preview: truncate(mentionDirectivesToText(content), 140),
      requesterPrincipalId: requesterPrincipalId ?? null,
      portalPrincipalIds: [...(await customersAmong(recipients))],
    },
  }
}

/**
 * Notification target for `ticket.note_added`: watching TEAM MEMBERS only —
 * a requester-watcher is structurally excluded by the role filter, so an
 * internal note can never leak to a customer through the watcher path.
 * Actor excluded. A watcher the note @-mentions is left out too: they get the
 * mention notice (conversation.note_mentioned) instead of a second, generic
 * one. addTicketNote writes the mention rows before it emits this event.
 */
export async function getTicketNoteAddedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'ticket.note_added') return null
  const { ticket, messageId, content, title, authorName } = event.data

  const watchers = await actorExcludedTicketWatchers(
    ticket.id as TicketId,
    event.actor.principalId,
    {
      agentsOnly: true,
    }
  )
  if (watchers.length === 0) return null

  // Both reads below key on the event's message id. Without one, or when it
  // is malformed or a read fails, the bell still rings: every watcher hears
  // it and the preview is the event's own content read as plain text.
  // The event carries markdown, where a mention is a directive holding the
  // principal id, so the preview prefers the stored doc, which shows `@Label`.
  let mentioned = new Set<PrincipalId>()
  let note: Parameters<typeof commentPlainText>[0] = { content: mentionDirectivesToText(content) }
  if (messageId) {
    try {
      const id = messageId as ConversationMessageId
      const [mentionRows, [stored]] = await Promise.all([
        db
          .select({ principalId: conversationMessageMentions.principalId })
          .from(conversationMessageMentions)
          .where(
            and(
              eq(conversationMessageMentions.conversationMessageId, id),
              inArray(conversationMessageMentions.principalId, watchers)
            )
          ),
        db
          .select({
            content: conversationMessages.content,
            contentJson: conversationMessages.contentJson,
          })
          .from(conversationMessages)
          .where(
            and(
              eq(conversationMessages.id, id),
              eq(conversationMessages.ticketId, ticket.id as TicketId)
            )
          )
          .limit(1),
      ])
      mentioned = new Set(mentionRows.map((r) => r.principalId))
      if (stored) note = stored
    } catch (error) {
      log.warn(
        { err: error, ticketId: ticket.id, messageId },
        'ticket note bell: note lookup failed, using the event content'
      )
    }
  }
  const recipients = watchers.filter((id) => !mentioned.has(id))
  if (recipients.length === 0) return null

  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: {
      ticketId: ticket.id,
      title,
      authorName: authorName ?? 'A teammate',
      preview: truncate(mentionDirectivesToText(commentPlainText(note)), 140),
    },
  }
}

/**
 * Notification target for `ticket.subscriber_added`: the person a teammate
 * added as a watcher, so they know why the ticket's bells start reaching them.
 * Nobody hears about their own watch, so a self watch (actor = subscriber)
 * bells no one. The add is teammate-only and checked against the teammate's
 * view of the ticket when it is made; the role filter here keeps the bell on
 * the team even for a row some later path writes for a customer.
 */
export async function getTicketSubscriberAddedTargets(
  event: EventData
): Promise<HookTarget | null> {
  if (event.type !== 'ticket.subscriber_added') return null
  const { ticket, title, subscriberPrincipalId } = event.data
  if (subscriberPrincipalId === event.actor.principalId) return null

  const [subscriber] = await db
    .select({ type: principal.type, role: principal.role })
    .from(principal)
    .where(eq(principal.id, subscriberPrincipalId as PrincipalId))
    .limit(1)
  if (subscriber?.type !== 'user' || !isTeamMember(subscriber.role)) return null

  return {
    type: 'notification',
    target: { principalIds: [subscriberPrincipalId as PrincipalId] },
    config: {
      ticketId: ticket.id,
      title,
      authorName: await actorNameOf(event.actor, 'A teammate'),
    },
  }
}

/**
 * Notification target for `ticket.external_status_changed`: agent watchers
 * only (the requester never hears about tracker plumbing — customer-facing
 * resolution flows through the mapped ticket.status_changed stage crossing).
 * The actor is the integration's service principal; exclusion is a no-op
 * unless that principal somehow watches the ticket.
 */
export async function getTicketExternalStatusChangedTargets(
  event: EventData
): Promise<HookTarget | null> {
  if (event.type !== 'ticket.external_status_changed') return null
  const {
    ticket,
    title,
    integrationType,
    externalDisplayId,
    externalUrl,
    externalStatus,
    transition,
  } = event.data

  const recipients = await actorExcludedTicketWatchers(
    ticket.id as TicketId,
    event.actor.principalId,
    { agentsOnly: true }
  )
  if (recipients.length === 0) return null

  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: {
      ticketId: ticket.id,
      title,
      integrationType,
      reference: externalDisplayId,
      url: externalUrl,
      externalStatus,
      transition,
    },
  }
}

/**
 * Notification target for `message.created` (WO-3 slice 5): only a
 * VISITOR-sent message bells the team. Recipients are the teammates (type
 * `user`, role admin or member) whose own scope holds the conversation, with
 * the conversation re-read by id, so a first message reaches the teammate
 * routing just chose. A conversation paired with a customer ticket bells no
 * one here (the ticket's watcher fan-out replaces it, see below).
 *
 * The anti-spam presence gate is NOT applied here: it runs in the
 * notification hook (events/handlers/notification.ts), which reads the
 * config's `isFirstMessage` and holds a follow-up back only while one of
 * these recipients is online, or while presence cannot be read.
 */
export async function getMessageCreatedTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'message.created') return null
  if (event.data.message.senderType !== 'visitor') return null

  // CONVERGENCE PHASE 1a (the one behavior change the changelog flags):
  // suppress the team-wide bell for a conversation paired with a CUSTOMER
  // ticket. The write redirect (ticket-message.service.ts) emits
  // `ticket.replied` ALONGSIDE `message.created` on a linked pair, and the
  // watcher-scoped fan-out that rides it (getTicketRepliedTargets +
  // getTicketRepliedEmailTargets) replaces the team-wide bell — non-watcher
  // teammates no longer get belled for pair-conversation visitor messages.
  // Pair-less conversations are untouched.
  const { resolvePairTicketIdForConversation } =
    await import('@/lib/server/domains/tickets/pair-thread.service')
  const pairTicketId = await resolvePairTicketIdForConversation(
    event.data.message.conversationId as ConversationId
  )
  if (pairTicketId) return null

  // A conversation in Spam bells no one: read by id, not from the payload, so
  // a thread filed after the event was raised (the AI classifier files after
  // the create) is caught too.
  const [current] = await db
    .select({ status: conversations.status, endReason: conversations.endReason })
    .from(conversations)
    .where(eq(conversations.id, event.data.message.conversationId as ConversationId))
    .limit(1)
  if (current?.status === 'closed' && current.endReason === 'spam') return null

  const team = await db
    .select({ id: principal.id, type: principal.type, role: principal.role })
    .from(principal)
    .where(and(eq(principal.type, 'user'), inArray(principal.role, ['admin', 'member'])))
  // Only the teammates whose scope holds the conversation. Read by id, not
  // from the payload: the payload is the conversation as it was before
  // routing, so a first message would miss the teammate routing just chose.
  const recipients = await conversationRecipients(event.data.message.conversationId, team)
  if (recipients.length === 0) return null

  const authorName = event.data.message.authorName ?? 'A visitor'
  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: {
      conversationId: event.data.conversation.id,
      authorName,
      preview: truncate(event.data.message.content, 140),
      isFirstMessage: event.data.isFirstMessage,
      // A customer message that leaves the conversation closed (a button tap
      // on a block posted after the close) never reaches an open inbox, so
      // the hook's presence gate must not hold its bell back. A rating keeps
      // the gate: it answers the close rather than asking for help.
      stillClosed: current?.status === 'closed' && event.data.message.blockReplyKind !== 'csat',
    },
  }
}

// ============================================================================
// Ticket + SLA lifecycle email targets (support platform)
//
// Five exported builders returning `type: 'email'` HookTargets, one target per
// recipient (the relay derives an idempotent per-recipient job id, so this is
// redrain-safe). Unlike the bells above — one target, copy derived per principal
// in the notification handler — email targets bake `kind` + a per-audience
// `ctaUrl` into each target's TicketEmailConfig, so the email hook stays a dumb
// switch. All builders take the HookContext for portalBaseUrl/workspaceName/
// logoUrl and ride the notification preference matrix (shouldNotify, which
// subsumes the global emailMuted kill switch). See scratchpad plan D3/D4/D6/D8.
// ============================================================================

/**
 * The pair's conversation id for a customer ticket. Every requester-holding
 * customer ticket is a pair (intake creates the backing conversation), so the
 * requester-facing paths below always resolve one.
 */
async function pairConversationId(ticketId: TicketId): Promise<string | null> {
  const [row] = await db
    .select({ conversationId: ticketConversations.conversationId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.ticketId, ticketId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .limit(1)
  return row?.conversationId ?? null
}

/**
 * Requester deep link for a ticket email: the pair's conversation thread on
 * the converged Messages surface (there is no standalone requester ticket
 * page).
 */
async function requesterTicketUrl(origins: SectionOrigins, ticketId: TicketId): Promise<string> {
  const conversationId = await pairConversationId(ticketId)
  return sectionUrl('support', conversationId ? `/support/${conversationId}` : '/support', origins)
}

/** Agent inbox deep link (tickets + conversations both select by `?i=`). */
function inboxUrl(portalBaseUrl: string, id: string): string {
  return `${portalBaseUrl}/admin/inbox?i=${id}`
}

/**
 * The subset of `principalIds` whose stored preferences allow email for the
 * given matrix key. A principal with no preferences row defaults to allowed
 * (the matrix default is on — see notification-matrix.ts), matching the
 * changelog/status email paths.
 */
async function filterByEmailPreference(
  principalIds: PrincipalId[],
  matrixKey: string
): Promise<Set<PrincipalId>> {
  if (principalIds.length === 0) return new Set()
  const prefsMap = await batchGetNotificationPreferences(principalIds)
  return new Set(
    principalIds.filter((id) => {
      const prefs = prefsMap.get(id)
      return prefs ? shouldNotify(prefs, matrixKey, 'email') : true
    })
  )
}

/**
 * The principals to email, and the address for each.
 *
 * Two independent questions — is there anywhere to send, and does this person
 * want this kind of mail — asked together because every ticket and SLA builder
 * needs both and neither depends on the other. Returning the map alongside the
 * list saves each caller re-deriving it.
 */
export async function resolveEligibleRecipients(
  principalIds: PrincipalId[],
  matrixKey: string
): Promise<{ recipients: PrincipalId[]; emailMap: Map<PrincipalId, ContactEmail> }> {
  if (principalIds.length === 0) return { recipients: [], emailMap: new Map() }
  const [emailMap, eligible] = await Promise.all([
    resolveContactRecipients(principalIds),
    filterByEmailPreference(principalIds, matrixKey),
  ])
  return {
    recipients: principalIds.filter((id) => emailMap.has(id) && eligible.has(id)),
    emailMap,
  }
}

/** Ticket facts re-read from the row when the payload doesn't carry them. */
async function readTicketFacts(ticketId: TicketId): Promise<{
  requesterPrincipalId: PrincipalId | null
  title: string
  assignedTeamId: TeamId | null
} | null> {
  const [row] = await db
    .select({
      requesterPrincipalId: tickets.requesterPrincipalId,
      title: tickets.title,
      assigneeTeamId: tickets.assigneeTeamId,
    })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .limit(1)
  if (!row) return null
  return {
    requesterPrincipalId: (row.requesterPrincipalId as PrincipalId | null) ?? null,
    title: row.title,
    assignedTeamId: (row.assigneeTeamId as TeamId | null) ?? null,
  }
}

/**
 * THE constructor for an email hook target.
 *
 * `HookTarget.target` is `unknown` — it has to be, since it carries Slack
 * channels and webhook URLs too — so branding `EmailTarget.email` enforces
 * nothing on an object literal. Requiring a `ContactEmail` HERE is what makes
 * "the address came from the resolver" a compile-time fact rather than a
 * convention, and it is the only place the cast to the erased wire type
 * happens.
 */
export function emailTarget(
  to: { principalId: PrincipalId; email: ContactEmail },
  unsubscribeUrl: string,
  config: Record<string, unknown>
): HookTarget {
  return {
    type: 'email',
    target: {
      email: to.email,
      unsubscribeUrl,
      principalId: to.principalId,
    } satisfies EmailTarget,
    config,
  }
}

function ticketEmailTarget(
  to: { principalId: PrincipalId; email: ContactEmail },
  config: Record<string, unknown>
): HookTarget {
  return emailTarget(to, '', config)
}

interface BaseTicketConfigParams {
  kind: TicketEmailKind
  ticketId?: TicketId
  ticketLabel: string
  title: string
  ctaUrl: string
  context: HookContext
  messageBody?: string
  authorName?: string
  statusChange?: { previousLabel: string | null; newLabel: string | null }
  /** B22: a null-stage close ("Won't do"/"Duplicate") renders generic "was
   *  closed" copy instead of the "was resolved" copy (see ticketEventCopy). */
  closedGeneric?: boolean
  /** Customer-facing kinds: a customer the ticket was shared with rather than
   *  the person who opened it (copy never calls it theirs). */
  audience?: 'requester' | 'participant'
}

/** The TicketEmailConfig fields every kind shares; the two audience wrappers
 *  below spread this and add only their audience-specific fields, so a new
 *  shared field is added in one place. */
function baseTicketConfig(params: BaseTicketConfigParams): Record<string, unknown> {
  return {
    kind: params.kind,
    workspaceName: params.context.workspaceName,
    logoUrl: params.context.logoUrl ?? undefined,
    preferencesUrl: `${params.context.portalBaseUrl}/settings/preferences`,
    ticketLabel: params.ticketLabel,
    title: params.title,
    ticketId: params.ticketId,
    ctaUrl: params.ctaUrl,
    messageBody: params.messageBody,
    authorName: params.authorName,
    statusChange: params.statusChange,
    closedGeneric: params.closedGeneric,
    audience: params.audience,
  }
}

/**
 * Requester-facing config: the ticket's From (resolveTicketSender: the linked
 * conversation's thread sender, else support's address) under its sender name
 * or the workspace name, and, when an inbound-capable email channel is configured, a signed
 * per-ticket Reply-To for reply-by-email (D8/D9). Both are null-safe: absent
 * means branded EMAIL_FROM and a portal-only footer.
 *
 * The name travels as its own field rather than inside `from`, so it survives
 * the send-time re-check of the address and still applies when that re-check
 * falls back to the platform default.
 */
async function requesterFacingConfig(
  params: BaseTicketConfigParams & { ticketId: TicketId; assignedTeamId: TeamId | null }
): Promise<Record<string, unknown>> {
  const { resolveTicketSender } =
    await import('@/lib/server/domains/channel-accounts/sender-resolver')
  const { inboundTicketReplyToAddress } =
    await import('@/lib/server/domains/conversation/conversation.email-channel')
  const { currentMailSlug } =
    await import('@/lib/server/domains/conversation/conversation.mail-slug')
  const sender = await resolveTicketSender(params.ticketId)
  // The mail slug names this workspace in the address, which is what lets a
  // shared inbound domain route the reply back. With none to mint under there is
  // no routable address: the ticket email then carries no Reply-To and its
  // footer points at the portal thread.
  const replyTo = inboundTicketReplyToAddress(params.ticketId, currentMailSlug()) ?? undefined
  return {
    ...baseTicketConfig(params),
    purpose: ticketEmailPurpose(params.kind, 'customers'),
    from: sender?.from,
    fromDisplayName: sender?.senderName ?? params.context.workspaceName,
    replyTo,
  }
}

/** Agent-facing config: branded EMAIL_FROM, no reply-by-email, inbox CTA. */
function agentFacingConfig(
  params: BaseTicketConfigParams & {
    clockLabel?: string
    dueLabel?: string
    clock?: string
    dueAt?: string
  }
): Record<string, unknown> {
  return {
    ...baseTicketConfig(params),
    purpose: ticketEmailPurpose(params.kind, 'team'),
    clockLabel: params.clockLabel,
    dueLabel: params.dueLabel,
    // Raw facts, so the email names the clock and due time in the reader's language.
    ...(params.clock ? { clock: params.clock } : {}),
    ...(params.dueAt ? { dueAt: params.dueAt } : {}),
  }
}

/**
 * One target per recipient, routing the requester to requesterFacingConfig
 * (portal CTA, the ticket's sender, reply-by-email), a customer the ticket
 * was shared with to the same customer-facing config in its participant
 * wording, and every other watcher to agentFacingConfig (inbox CTA, branded
 * From). Shared by the replied + resolved builders, whose only differences are
 * `kind` and the carried facts.
 */
async function buildRequesterOrAgentTargets(params: {
  recipients: PrincipalId[]
  emailMap: Map<PrincipalId, ContactEmail>
  requesterPrincipalId: PrincipalId | null
  /** Customers the (customer) ticket was shared with, among `recipients`. */
  participantIds?: ReadonlySet<PrincipalId>
  kind: 'reply' | 'status_resolved'
  ticketId: TicketId
  ticketLabel: string
  title: string
  assignedTeamId: TeamId | null
  context: HookContext
  messageBody?: string
  authorName?: string
  /** The author's name on the requester's copy, when it differs from `authorName`. */
  requesterAuthorName?: string
  statusChange?: { previousLabel: string | null; newLabel: string | null }
  /** B22: forwarded onto the email config (see BaseTicketConfigParams). */
  closedGeneric?: boolean
}): Promise<HookTarget[]> {
  const { recipients, emailMap, requesterPrincipalId, context } = params
  const facts = {
    kind: params.kind,
    ticketId: params.ticketId,
    ticketLabel: params.ticketLabel,
    title: params.title,
    messageBody: params.messageBody,
    authorName: params.authorName,
    statusChange: params.statusChange,
    closedGeneric: params.closedGeneric,
  }
  const targets: HookTarget[] = []
  for (const id of recipients) {
    const email = emailMap.get(id)!
    const asParticipant = params.participantIds?.has(id) === true
    const config =
      (requesterPrincipalId != null && id === requesterPrincipalId) || asParticipant
        ? await requesterFacingConfig({
            ...facts,
            authorName: params.requesterAuthorName ?? facts.authorName,
            ctaUrl: await requesterTicketUrl(hookOrigins(context), params.ticketId),
            assignedTeamId: params.assignedTeamId,
            context,
            audience: asParticipant ? 'participant' : 'requester',
          })
        : agentFacingConfig({
            ...facts,
            ctaUrl: inboxUrl(context.portalBaseUrl, params.ticketId),
            context,
          })
    targets.push(ticketEmailTarget({ principalId: id, email }, config))
  }
  return targets
}

/**
 * `ticket.created` → a single confirmation email to the requester. Uniquely,
 * the actor is NOT excluded (the filer is exactly who gets the ack), and this is
 * direct-to-requester, never watcher-sourced. Gated on the support-tickets flag,
 * a resolvable non-synthetic requester address, and the `ticket_created` matrix
 * key.
 */
export async function getTicketCreatedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.created') return []
  if (!(await isSupportTicketsEnabled())) return []

  const t = event.data.ticket
  // Only a `customer` ticket is a requester-facing thread; internal ticket types
  // (back_office/tracker) can carry a requesterPrincipalId but must never send
  // that person a customer confirmation + reply-by-email address — the symmetric
  // guard to the inbound `tkt-` path's `ticket.type !== 'customer'` drop.
  if ((t.type as string) !== 'customer') return []
  const ticketId = t.id as TicketId
  let requesterPrincipalId = (t.requesterPrincipalId as string | null | undefined) ?? null
  let title = (t.title as string | undefined) ?? null
  let assignedTeamId = (t.assignedTeamId as string | null | undefined) ?? null

  if (!requesterPrincipalId || title == null) {
    const facts = await readTicketFacts(ticketId)
    if (!facts) return []
    requesterPrincipalId = requesterPrincipalId ?? facts.requesterPrincipalId
    title = title ?? facts.title
    assignedTeamId = assignedTeamId ?? facts.assignedTeamId
  }
  if (!requesterPrincipalId || title == null) return []

  const requester = requesterPrincipalId as PrincipalId
  const emailMap = await resolveContactRecipients([requester])
  const email = emailMap.get(requester)
  if (!email) return []

  const eligible = await filterByEmailPreference([requester], 'ticket_created')
  if (!eligible.has(requester)) return []

  const config = await requesterFacingConfig({
    kind: 'created',
    ticketId,
    ticketLabel: formatTicketNumber(t.number),
    title,
    ctaUrl: await requesterTicketUrl(hookOrigins(context), ticketId),
    assignedTeamId: (assignedTeamId as TeamId | null) ?? null,
    context,
  })
  return [ticketEmailTarget({ principalId: requester, email }, config)]
}

/**
 * The plain-text body of the ticket reply email. The event carries the reply
 * as markdown, but a reply is not always written as markdown, so the stored
 * message decides how it reads:
 * - a reply with a doc (the rich composer) shows the doc's words;
 * - a reply with no doc was written as plain text, and shows exactly that
 *   (`__init__` stays `__init__`);
 * - when the message cannot be read, the event's markdown is read as words.
 * One read by primary key per email-bound reply. A mention is `@Label` on
 * every path, cleaned before a parse and after it.
 */
async function ticketReplyEmailBody(
  eventMarkdown: string,
  messageId: ConversationMessageId,
  loadStored: () => Promise<{ content: string; contentJson: TiptapContent | null } | null>
): Promise<string> {
  // The read and the doc walk are both guarded: a lost connection or a stored
  // doc of an unexpected shape must not cost every recipient their email.
  try {
    const stored = await loadStored()
    if (stored?.contentJson) {
      const words = tiptapJsonToEmailText(stored.contentJson)
      if (words) return mentionDirectivesToText(words)
    } else if (stored?.content.trim()) {
      return mentionDirectivesToText(stored.content)
    }
  } catch (error) {
    log.warn(
      { err: error, messageId },
      'ticket reply email: stored reply unreadable, using the event content'
    )
  }
  return mentionDirectivesToText(markdownToEmailText(mentionDirectivesToText(eventMarkdown)))
}

/**
 * `ticket.replied` (agent reply only) → the ticket's team-member watchers plus
 * the emailable (customer-ticket) requester while they watch, minus the actor,
 * filtered by email preference. Each recipient gets kind `reply` with the
 * full reply body; the requester's target is requester-facing (portal CTA,
 * the ticket's sender, reply-by-email), agent watchers get the inbox CTA and branded
 * From (D3 sequencing note).
 */
export async function getTicketRepliedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.replied') return []
  const { ticket, content, senderType, title, authorName, requesterPrincipalId, messageId } =
    event.data
  if (senderType !== 'agent') return []
  if (!(await isSupportTicketsEnabled())) return []
  // Internal (back-office/tracker) tickets never email their nominal requester
  // a portal CTA or reply-by-email address — same gate as the created builder;
  // agent watchers still get their inbox-facing emails below.
  const emailableRequester =
    (ticket.type as string) === 'customer'
      ? ((requesterPrincipalId as string | null | undefined) ?? null)
      : null

  const ticketId = ticket.id as TicketId
  const requester = emailableRequester as PrincipalId | null
  const { getTicketNotifiableWatchers } =
    await import('@/lib/server/domains/tickets/ticket-subscription.service')
  const watchers = (await getTicketNotifiableWatchers(ticketId, requester)).filter(
    (id) => id !== event.actor.principalId
  )
  if (watchers.length === 0) return []

  // Teammates who watch: their own email settings, "Pause all email" included.
  const team = await resolveEligibleRecipients(
    watchers.filter((id) => id !== requester),
    'ticket_replied'
  )
  const recipients = [...team.recipients]
  const emailMap = team.emailMap
  let requesterAuthorName: string | undefined
  // The requester gets this email only when no conversation of theirs carries
  // the reply: on a ticket's conversation the conversation email is their one
  // copy (see domains/tickets/ticket-reply-email.ts). A reply is not a
  // notification, so "Pause all email" does not stop it here either.
  const ticketEmail = await import('@/lib/server/domains/tickets/ticket-reply-email')
  if (requester && watchers.includes(requester)) {
    const sendsHere =
      !(await ticketEmail.conversationEmailCarriesReplies(ticketId, requester)) &&
      (await ticketEmail.requesterWantsReplyEmail(ticketId, requester))
    const address = sendsHere ? (await resolveContactRecipients([requester])).get(requester) : null
    if (address) {
      recipients.push(requester)
      emailMap.set(requester, address)
      // The event carries the name integrators see. The requester's copy names
      // the author as their thread does (an API key shows as the support team).
      requesterAuthorName = await ticketEmail.replyAuthorNameForRequester(
        messageId as ConversationMessageId,
        authorName
      )
    }
  }
  if (recipients.length === 0) return []

  const assignedTeamId = ((ticket.assignedTeamId as string | null | undefined) ??
    null) as TeamId | null

  return buildRequesterOrAgentTargets({
    recipients,
    emailMap,
    requesterPrincipalId: emailableRequester as PrincipalId | null,
    kind: 'reply',
    ticketId,
    ticketLabel: formatTicketNumber(ticket.number),
    title,
    assignedTeamId,
    context,
    messageBody: await ticketReplyEmailBody(content, messageId as ConversationMessageId, () =>
      ticketEmail.storedReplyContent(messageId as ConversationMessageId)
    ),
    authorName: authorName ?? undefined,
    requesterAuthorName,
  })
}

/**
 * `ticket.subscriber_added` with reason 'participant' (a customer ticket was
 * shared with someone) → one email telling them, with the customer view: the
 * portal thread link, the team's From, the ticket's reply-by-email address.
 * The link carries no sign-in of its own (forwarding it grants nothing); a
 * person without an account takes part by email. Rides the 'ticket_replied'
 * preference (the replies are what they will hear about), skips teammates and
 * anyone without a real address, and goes once a day per ticket and person,
 * so removing and re-adding someone can't be used to mail them repeatedly.
 */
export async function getTicketSharedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.subscriber_added') return []
  const { ticket, title, subscriberPrincipalId, reason } = event.data
  if (reason !== 'participant') return []
  if ((ticket.type as string) !== 'customer') return []
  if (!(await isSupportTicketsEnabled())) return []
  const subscriber = subscriberPrincipalId as PrincipalId
  if (!(await customersAmong([subscriber])).has(subscriber)) return []

  const { recipients, emailMap } = await resolveEligibleRecipients([subscriber], 'ticket_replied')
  const email = recipients.length > 0 ? emailMap.get(subscriber) : undefined
  if (!email) return []

  const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
  const { count } = await incrementBucket({
    key: `ticket:shared-email:${ticket.id}:${subscriber}`,
    windowSeconds: 24 * 60 * 60,
  })
  if (count !== null && count > 1) return []

  const ticketId = ticket.id as TicketId
  const config = await requesterFacingConfig({
    kind: 'shared',
    ticketId,
    ticketLabel: formatTicketNumber(ticket.number),
    title,
    ctaUrl: await requesterTicketUrl(hookOrigins(context), ticketId),
    assignedTeamId: ((ticket.assignedTeamId as string | null | undefined) ?? null) as TeamId | null,
    context,
    // Named only for a person; otherwise the copy says the workspace's team.
    authorName:
      event.actor.type === 'user' ? (await actorNameOf(event.actor, '')) || undefined : undefined,
    audience: 'participant',
  })
  return [ticketEmailTarget({ principalId: subscriber, email }, config)]
}

/**
 * `ticket.status_changed` → a resolution email, but only on a genuine category
 * crossing INTO `closed` (deliberately narrower than the bell, which fires on
 * any public stage crossing; both ride the `ticket_status_changed` matrix key).
 * Recipients = team-member watchers plus the emailable requester, minus the
 * actor. The requester is INCLUDED ONLY THROUGH their subscription row (B18:
 * auto-subscribed at creation with reason 'requester', so the portal's "Stop
 * watching" toggle, which deletes the row, also quiets this email; a later
 * requester reply re-subscribes them).
 * `emailableRequester` below is NOT recipient sourcing: it only splits the
 * watching requester's config onto the requester-facing shape (portal CTA,
 * reply-by-email) vs the agent-facing one.
 *
 * Null-stage closes (B22): a status with no `publicStage` ("Won't do",
 * "Duplicate") still emails on the closed crossing, but with the generic
 * 'Closed' label and `closedGeneric` copy — the internal status name never
 * leaks, and the email no longer claims a won't-do ticket was "resolved".
 * Stage labels resolve at build time via getStageLabels.
 */
export async function getTicketResolvedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.status_changed') return []
  const { ticket, previousStatus, newStatus, stage, previousStage, requesterPrincipalId, title } =
    event.data
  if (!(newStatus === 'closed' && previousStatus !== 'closed')) return []
  if (!(await isSupportTicketsEnabled())) return []

  // Same customer-type gate as the created/replied builders: internal tickets
  // never email their nominal requester (agent watchers keep theirs).
  const emailableRequester =
    (ticket.type as string) === 'customer'
      ? ((requesterPrincipalId as string | null | undefined) ?? null)
      : null

  const ticketId = ticket.id as TicketId
  const { getTicketNotifiableWatchers } =
    await import('@/lib/server/domains/tickets/ticket-subscription.service')
  // B18: no unconditional requester add — the row decides (see the doc).
  const recipientIds = new Set<PrincipalId>(
    (
      await getTicketNotifiableWatchers(ticketId, emailableRequester as PrincipalId | null, {
        withParticipants: true,
      })
    ).filter((id) => id !== event.actor.principalId)
  )
  if (recipientIds.size === 0) return []

  const ids = [...recipientIds]
  const { recipients, emailMap } = await resolveEligibleRecipients(ids, 'ticket_status_changed')
  if (recipients.length === 0) return []
  // On a customer ticket, the customers it was shared with get the customer
  // email too (never the agent one with its inbox link).
  const participantIds = new Set(
    emailableRequester != null
      ? [...(await customersAmong(recipients))].filter((id) => id !== emailableRequester)
      : []
  )

  const { getStageLabels } = await import('@/lib/server/domains/settings/settings.tickets')
  const stageLabels = await getStageLabels()
  const newLabel = stage ? (stageLabels[stage as keyof typeof stageLabels] ?? stage) : null
  const previousLabel = previousStage
    ? (stageLabels[previousStage as keyof typeof stageLabels] ?? previousStage)
    : null

  const assignedTeamId = ((ticket.assignedTeamId as string | null | undefined) ??
    null) as TeamId | null

  return buildRequesterOrAgentTargets({
    recipients,
    emailMap,
    requesterPrincipalId: emailableRequester as PrincipalId | null,
    kind: 'status_resolved',
    participantIds,
    ticketId,
    ticketLabel: formatTicketNumber(ticket.number),
    title,
    assignedTeamId,
    context,
    statusChange: { previousLabel, newLabel },
    // B22: the generic-close copy branch ("was closed", not "was resolved").
    closedGeneric: stage == null,
  })
}

/**
 * `ticket.assigned` → agent emails: the direct assignee (kind `assigned`) and a
 * newly-assigned team's members (kind `assigned_team`), actor-excluded — the
 * same recipient set as the bell (computeTicketAssignmentRecipients), filtered
 * by the `ticket_assigned` matrix key. Inbox CTA, branded From.
 */
export async function getTicketAssignedEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.assigned') return []
  if (!(await isSupportTicketsEnabled())) return []
  const { ticket, assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId } =
    event.data

  const { directAssignee, teamMemberIds } = await computeTicketAssignmentRecipients(
    ticket.id as TicketId,
    { assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId },
    event.actor.principalId
  )

  const kindById = new Map<PrincipalId, 'assigned' | 'assigned_team'>()
  if (directAssignee) kindById.set(directAssignee, 'assigned')
  for (const id of teamMemberIds) if (!kindById.has(id)) kindById.set(id, 'assigned_team')
  if (kindById.size === 0) return []

  const ids = [...kindById.keys()]
  const { recipients, emailMap } = await resolveEligibleRecipients(ids, 'ticket_assigned')
  if (recipients.length === 0) return []

  const ticketId = ticket.id as TicketId
  const ticketLabel = formatTicketNumber(ticket.number)
  const ctaUrl = inboxUrl(context.portalBaseUrl, ticketId)
  // EventTicketRef carries no title (unlike the replied/status payloads), so
  // re-read it for the assignment copy — but only once we know there's a recipient.
  const title = (await readTicketFacts(ticketId))?.title ?? `Ticket ${ticketLabel}`

  return recipients.map((id) =>
    ticketEmailTarget(
      { principalId: id, email: emailMap.get(id)! },
      agentFacingConfig({ kind: kindById.get(id)!, ticketId, ticketLabel, title, ctaUrl, context })
    )
  )
}

/** ISO due-date → a short "Jul 17, 02:00 UTC" label for SLA and ticket due-date emails. */
function formatSlaDue(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  })
}

/**
 * `sla.approaching_breach` / `sla.breached` → agent emails. SLA events are
 * conversation-scoped, so this re-reads the conversation for its assigned agent
 * (preferred) else the assigned team's members (getAssistantHandedOffTargets
 * pattern). kinds `sla_warning` / `sla_breach`, matrix keys of the same name,
 * inbox CTA on the conversation. No ticket threading (there is no ticket).
 * A conversation clock on a closed conversation mails nobody.
 */
export async function getSlaEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'sla.approaching_breach' && event.type !== 'sla.breached') return []
  const { conversationId, clock, dueAt, ticketId } = event.data
  if (!(await isProductOn('support'))) return []

  const [conv] = await db
    .select({
      status: conversations.status,
      // A removed teammate is never alerted: their conversation falls back to its team.
      assignedAgentPrincipalId: currentOwnerSql(conversations.assignedAgentPrincipalId),
      assignedTeamId: conversations.assignedTeamId,
      visitorName: principal.displayName,
    })
    .from(conversations)
    .leftJoin(principal, eq(conversations.visitorPrincipalId, principal.id))
    .where(eq(conversations.id, conversationId as ConversationId))
    .limit(1)
  if (!conv) return []
  // A closed conversation keeps an unsettled first-response clock when it was
  // closed without a reply (spam, a duplicate), and that clock still breaches.
  // Nobody can act on it, so nobody is mailed. A ticket's clock runs on even
  // after its conversation closes, so it still mails.
  if (!ticketId && conv.status === 'closed') return []

  let recipientIds: PrincipalId[]
  if (conv.assignedAgentPrincipalId) {
    recipientIds = [conv.assignedAgentPrincipalId as PrincipalId]
  } else if (conv.assignedTeamId) {
    const { listTeamMemberPrincipalIds } = await import('@/lib/server/domains/teams')
    recipientIds = await listTeamMemberPrincipalIds(conv.assignedTeamId as TeamId)
  } else {
    return []
  }
  // The scope rule still decides who hears: a team member whose own scope
  // does not hold the conversation is not mailed.
  recipientIds = await conversationRecipients(conversationId, recipientIds, {
    assigneePrincipalId: conv.assignedAgentPrincipalId,
    teamId: conv.assignedTeamId,
  })
  if (recipientIds.length === 0) return []

  // The copy kind and the preference matrix key are the same string.
  const kind =
    event.type === 'sla.approaching_breach' ? ('sla_warning' as const) : ('sla_breach' as const)

  const { recipients, emailMap } = await resolveEligibleRecipients(recipientIds, kind)
  if (recipients.length === 0) return []

  const title = conv.visitorName ?? 'a customer'
  const clockLabel =
    clock === 'first_response'
      ? 'first response'
      : clock === 'next_response'
        ? 'next response'
        : clock === 'time_to_resolve'
          ? 'time to resolve'
          : 'resolution'
  const dueLabel = formatSlaDue(dueAt)
  const ctaUrl = inboxUrl(context.portalBaseUrl, conversationId)

  return recipients.map((id) =>
    ticketEmailTarget(
      { principalId: id, email: emailMap.get(id)! },
      agentFacingConfig({
        kind,
        ticketLabel: '',
        title,
        ctaUrl,
        context,
        clockLabel,
        dueLabel,
        clock,
        dueAt,
      })
    )
  )
}

/**
 * Who hears a ticket's due-date alerts: the assignee when there is one, else
 * the assigned team's members, else nobody (the getSlaEmailTargets rule). Read
 * off the event's ticket ref, which the sweep built from the row at the moment
 * it noticed the deadline. A removed teammate is never alerted: like an SLA
 * alert, the ticket falls back to its team. There is no actor to exclude: a
 * timer fired it.
 */
async function ticketDueRecipients(ticket: {
  assignedPrincipalId?: string | null
  assignedTeamId?: string | null
}): Promise<PrincipalId[]> {
  const owner = await currentOwnerOf(ticket.assignedPrincipalId as PrincipalId | null | undefined)
  if (owner) return [owner]
  if (!ticket.assignedTeamId) return []
  const { listTeamMemberPrincipalIds } = await import('@/lib/server/domains/teams')
  return listTeamMemberPrincipalIds(ticket.assignedTeamId as TeamId)
}

/**
 * Notification target for `ticket.due_soon` / `ticket.overdue`: one combined
 * bell for the ticket's responsible teammates (see ticketDueRecipients). The
 * handler words the row from the title and stores the due date with it.
 */
export async function getTicketDueTargets(event: EventData): Promise<HookTarget | null> {
  if (event.type !== 'ticket.due_soon' && event.type !== 'ticket.overdue') return null
  const { ticket, title, dueAt } = event.data
  const recipients = await ticketDueRecipients(ticket)
  if (recipients.length === 0) return null
  return {
    type: 'notification',
    target: { principalIds: recipients },
    config: { ticketId: ticket.id, title, dueAt },
  }
}

/**
 * `ticket.due_soon` / `ticket.overdue` → agent emails to the same teammates as
 * the bell, filtered by the matrix key of the same name as the notification
 * type. kinds `due_soon` / `overdue`, inbox CTA, branded From, threaded on the
 * ticket.
 */
export async function getTicketDueEmailTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'ticket.due_soon' && event.type !== 'ticket.overdue') return []
  if (!(await isSupportTicketsEnabled())) return []
  const { ticket, title, dueAt } = event.data

  const recipientIds = await ticketDueRecipients(ticket)
  if (recipientIds.length === 0) return []

  const overdue = event.type === 'ticket.overdue'
  const matrixKey = overdue ? 'ticket_overdue' : 'ticket_due_soon'
  const { recipients, emailMap } = await resolveEligibleRecipients(recipientIds, matrixKey)
  if (recipients.length === 0) return []

  const ticketId = ticket.id as TicketId
  const config = agentFacingConfig({
    kind: overdue ? 'overdue' : 'due_soon',
    ticketId,
    ticketLabel: formatTicketNumber(ticket.number),
    title,
    ctaUrl: inboxUrl(context.portalBaseUrl, ticketId),
    context,
    dueLabel: formatSlaDue(dueAt),
    dueAt,
  })
  return recipients.map((id) =>
    ticketEmailTarget({ principalId: id, email: emailMap.get(id)! }, config)
  )
}

// ============================================================================
// Changelog Subscriber Targets
// ============================================================================

/**
 * The subscribers who could read the entry on the changelog itself: the
 * portal lets them in, the changelog audience allows them, and every
 * segment-gated label on the entry includes one of their segments. Anyone
 * else would be emailed what the page then hides from them.
 */
async function filterChangelogReaders(
  changelogId: ChangelogId,
  subscribers: Subscriber[]
): Promise<Subscriber[]> {
  if (subscribers.length === 0) return subscribers
  const [{ principalsWithPortalAccess }, { isAudienceOpenTo }, categoryService] = await Promise.all(
    [
      import('@/lib/server/domains/settings/portal-access.recipients'),
      import('@/lib/server/domains/changelog/changelog.audience'),
      import('@/lib/server/domains/changelog/changelog-category.service'),
    ]
  )

  const admitted = await principalsWithPortalAccess(
    subscribers.map((s) => s.principalId as PrincipalId)
  )
  const candidates = subscribers.filter((s) => admitted.has(s.principalId as PrincipalId))
  if (candidates.length === 0) return []

  // Fast path: a public changelog and an entry with no gated label let in
  // everyone the portal did.
  const [categoriesByEntry, { getChangelogSettings }] = await Promise.all([
    categoryService.getCategoriesForEntries([changelogId]),
    import('@/lib/server/domains/settings/settings.changelog'),
  ])
  const categories = categoriesByEntry.get(changelogId) ?? []
  const { audience } = await getChangelogSettings()
  if (audience !== 'authenticated' && categories.every((c) => c.segmentIds.length === 0)) {
    return candidates
  }

  const principalIds = candidates.map((s) => s.principalId as PrincipalId)
  const [principals, segmentRows] = await Promise.all([
    db
      .select({ id: principal.id, role: principal.role, type: principal.type })
      .from(principal)
      .where(inArray(principal.id, principalIds)),
    db
      .select({ principalId: userSegments.principalId, segmentId: userSegments.segmentId })
      .from(userSegments)
      .where(inArray(userSegments.principalId, principalIds)),
  ])
  const segmentsByPrincipal = new Map<string, Set<SegmentId>>()
  for (const row of segmentRows) {
    const set = segmentsByPrincipal.get(String(row.principalId)) ?? new Set<SegmentId>()
    set.add(row.segmentId as SegmentId)
    segmentsByPrincipal.set(String(row.principalId), set)
  }

  const readers = new Set<string>()
  for (const p of principals) {
    const actor: Actor = {
      principalId: p.id,
      role: (p.role ?? null) as Actor['role'],
      principalType: p.type as Actor['principalType'],
      segmentIds: segmentsByPrincipal.get(String(p.id)) ?? new Set(),
    }
    if (
      isAudienceOpenTo(audience, actor) &&
      categoryService.categoryGateAllows(categories, actor)
    ) {
      readers.add(String(p.id))
    }
  }
  return candidates.filter((s) => readers.has(s.principalId))
}

/** One person a changelog announcement is emailed to, at their delivery address. */
export interface ChangelogEmailRecipient {
  subscriber: Subscriber
  to: ContactEmail
}

/**
 * Who a changelog announcement reaches, less the person announcing it: every
 * subscriber who may read the entry (in-app), and of those the ones it is
 * emailed to, at their delivery address. The publish fan-out and the
 * editor's count by language both read it, so the count is the send.
 * `segmentIds` stands in for the entry's stored targeting (the editor's
 * unsaved choice).
 */
export async function changelogAudienceOf(
  changelogId: ChangelogId,
  actor: EventActor,
  opts: { segmentIds?: readonly string[] } = {}
): Promise<{ subscribers: Subscriber[]; emailRecipients: ChangelogEmailRecipient[] }> {
  const {
    changelogEntries,
    changelogEntryPosts,
    changelogSubscriptions,
    isNull,
    isNotNull,
    eq: eqOp,
  } = await import('@/lib/server/db')
  const { getChangelogSettings } = await import('@/lib/server/domains/settings/settings.changelog')

  // 1. Legacy linked-post subscribers (additive source).
  const linkedPosts = await db.query.changelogEntryPosts.findMany({
    where: eqOp(
      changelogEntryPosts.changelogEntryId,
      changelogId as import('@quackback/ids').ChangelogId
    ),
    columns: { postId: true },
  })
  const postIds = linkedPosts.map((lp) => lp.postId)

  const linkedPostSubscribers: Map<string, Subscriber> = new Map()
  for (const postId of postIds) {
    const subs = await getSubscribersForEvent(postId, 'status_change')
    for (const sub of subs) {
      if (!linkedPostSubscribers.has(sub.principalId)) {
        linkedPostSubscribers.set(sub.principalId, sub)
      }
    }
  }

  // 2. Dedicated changelog_subscriptions table (primary source).
  const subscriptionRows = await db
    .select({
      principalId: changelogSubscriptions.principalId,
      userId: principal.userId,
      email: user.email,
      contactEmail: principal.contactEmail,
      name: user.name,
    })
    .from(changelogSubscriptions)
    .innerJoin(principal, eqOp(changelogSubscriptions.principalId, principal.id))
    .innerJoin(user, eqOp(principal.userId, user.id))
    .where(and(isNull(changelogSubscriptions.unsubscribedAt), isNotNull(user.email)))

  const allSubscribers: Map<string, Subscriber> = new Map()
  for (const row of subscriptionRows) {
    if (!row.email) continue
    allSubscribers.set(row.principalId, {
      principalId: row.principalId,
      userId: row.userId!,
      email: row.email,
      contactEmail: row.contactEmail,
      name: row.name,
      reason: 'manual',
      notifyComments: false,
      notifyStatusChanges: true,
    })
  }

  // An explicit changelog unsubscribe (a row with unsubscribedAt set) must
  // exclude a principal from the additive linked-post source too.
  if (linkedPostSubscribers.size > 0) {
    const optOutRows = await db
      .select({ principalId: changelogSubscriptions.principalId })
      .from(changelogSubscriptions)
      .where(isNotNull(changelogSubscriptions.unsubscribedAt))
    const optOutIds = new Set<string>(optOutRows.map((r) => r.principalId))
    for (const [id, sub] of linkedPostSubscribers) {
      if (!allSubscribers.has(id) && !optOutIds.has(id)) {
        allSubscribers.set(id, sub)
      }
    }
  }

  // Segment targeting: a non-empty segmentIds list on the entry restricts the
  // whole fan-out (email + in-app, both subscriber sources) to principals
  // holding at least one targeted segment. An empty list broadcasts to every
  // subscriber — same "segment list, [] = everyone" convention as the
  // segment-gate primitive.
  const targetedSegmentIds =
    opts.segmentIds ??
    (
      await db
        .select({ segmentIds: changelogEntries.segmentIds })
        .from(changelogEntries)
        .where(eqOp(changelogEntries.id, changelogId as import('@quackback/ids').ChangelogId))
        .limit(1)
    )[0]?.segmentIds ??
    []
  if (targetedSegmentIds.length > 0) {
    const memberRows = await db
      .select({ principalId: userSegments.principalId })
      .from(userSegments)
      .where(inArray(userSegments.segmentId, targetedSegmentIds as SegmentId[]))
    const memberIds = new Set<string>(memberRows.map((r) => r.principalId))
    for (const id of allSubscribers.keys()) {
      if (!memberIds.has(id)) allSubscribers.delete(id)
    }
  }

  const subscribers = await filterChangelogReaders(changelogId as ChangelogId, [
    ...allSubscribers.values(),
  ])
  log.debug(
    {
      count: subscribers.length,
      post_count: postIds.length,
      targeted_segment_count: targetedSegmentIds.length,
      changelog_id: changelogId,
    },
    'found unique changelog subscribers (dedicated + linked-post union)'
  )
  // Filter out the actor
  const nonActorSubscribers = subscribers.filter(
    (subscriber) => !isActorSubscriber(subscriber, actor)
  )

  // Email targets — gated on the per-principal notification matrix
  // (changelog_published/email, which subsumes emailMuted) and the
  // changelog.emailsDisabled kill switch (in-app notification targets below
  // are unaffected by emailsDisabled — that switch is email-specific).
  const { emailsDisabled } = await getChangelogSettings()
  const eligibleSubscribers =
    emailsDisabled || nonActorSubscribers.length === 0
      ? []
      : await (async () => {
          const principalIds = nonActorSubscribers.map((s) => s.principalId)
          const prefsMap = await batchGetNotificationPreferences(principalIds)
          return nonActorSubscribers.filter((subscriber) => {
            const prefs = prefsMap.get(subscriber.principalId)
            return prefs ? shouldNotify(prefs, 'changelog_published', 'email') : true
          })
        })()

  // A blocked person gets no automated email (the delivery skips them too), so
  // they are no recipient and the count by language leaves them out.
  const blocked = new Set<string>()
  if (eligibleSubscribers.length > 0) {
    const blockedRows = await db
      .select({ id: principal.id })
      .from(principal)
      .where(
        and(
          inArray(
            principal.id,
            eligibleSubscribers.map((s) => s.principalId as PrincipalId)
          ),
          isNotNull(principal.blockedAt)
        )
      )
    for (const row of blockedRows) blocked.add(String(row.id))
  }

  // Both address fields already came back with the subscriber rows, so the
  // delivery address is decided here rather than in a second batched query.
  const emailRecipients: ChangelogEmailRecipient[] = []
  for (const subscriber of eligibleSubscribers) {
    if (blocked.has(subscriber.principalId)) continue
    const to = contactRecipientFrom({
      accountEmail: subscriber.email,
      contactEmail: subscriber.contactEmail,
    })
    if (to) emailRecipients.push({ subscriber, to })
  }
  return { subscribers: nonActorSubscribers, emailRecipients }
}

/**
 * Get subscriber targets for changelog.published events: the UNION of the
 * dedicated `changelog_subscriptions` table (primary, opt-out source) and
 * the legacy linked-post subscribers (additive — "subscribers of a feature
 * also hear it shipped"). An explicit changelog unsubscribe always wins over
 * the linked-post source, even for a principal who never had a
 * `changelog_subscriptions` row: {@link unsubscribeChangelog} upserts one.
 */
export async function getChangelogSubscriberTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  if (event.type !== 'changelog.published') return []

  const changelogId = event.data.changelog.id
  if (!changelogId) return []

  // With the Changelog product off the entry has nowhere to be read.
  const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
  if (!(await isFeatureEnabled('changelog'))) return []

  const { subscribers: nonActorSubscribers, emailRecipients } = await changelogAudienceOf(
    changelogId as ChangelogId,
    event.actor
  )
  if (nonActorSubscribers.length === 0) return []

  const targets: HookTarget[] = []

  // The email button and the bell open the entry itself, not the index.
  const changelogUrl = sectionUrl('changelog', `/changelog/${changelogId}`, hookOrigins(context))

  if (emailRecipients.length > 0) {
    const { batchGenerateChangelogUnsubscribeTokens } =
      await import('@/lib/server/domains/subscriptions/subscription.service')
    const [sender, tokenMap] = await Promise.all([
      surfaceSender('changelog'),
      batchGenerateChangelogUnsubscribeTokens(emailRecipients.map((r) => r.subscriber.principalId)),
    ])
    for (const { subscriber, to } of emailRecipients) {
      targets.push(
        emailTarget(
          { principalId: subscriber.principalId, email: to },
          `${context.portalBaseUrl}/unsubscribe?token=${tokenMap.get(subscriber.principalId)}`,
          {
            workspaceName: context.workspaceName,
            logoUrl: context.logoUrl ?? undefined,
            preferencesUrl: `${context.portalBaseUrl}/settings/preferences`,
            // The entry's own text; the email picks the version in the
            // reader's language by changelogId when it is sent.
            changelogId,
            changelogTitle: event.data.changelog.title,
            changelogUrl,
            contentPreview: event.data.changelog.contentPreview,
            contentHtml: event.data.changelog.contentHtml,
            eventType: 'changelog.published',
            ...sender,
          }
        )
      )
    }
  }

  // Notification targets
  if (nonActorSubscribers.length > 0) {
    targets.push({
      type: 'notification',
      target: {
        principalIds: nonActorSubscribers.map((s) => s.principalId),
      },
      config: {
        changelogId,
        changelogTitle: event.data.changelog.title,
        changelogUrl,
        contentPreview: event.data.changelog.contentPreview,
        eventType: 'changelog.published',
      },
    })
  }

  return targets
}

// ============================================================================
// Status Page Subscriber Targets
// ============================================================================

/**
 * The incident an update posted with "Notify subscribers" is about, as the
 * publish events carry it, with the update's own status and body. Null when
 * the update is not to be emailed: posted without it, or its row was never
 * stamped as emailed (the stamp commits with the event, so a row without it is
 * one the event must not speak for), or the incident has since been deleted.
 */
async function notifiedStatusUpdate(
  data: StatusIncidentUpdatedPayload
): Promise<{ incident: StatusIncidentEventData; body: string } | null> {
  if (data.notifySubscribers !== true || !data.updateId) return null
  const {
    statusIncidents,
    statusIncidentUpdates,
    statusIncidentComponents,
    isNull: isNullOp,
    eq: eqOp,
  } = await import('@/lib/server/db')
  const [update] = await db
    .select({
      status: statusIncidentUpdates.status,
      body: statusIncidentUpdates.body,
      notifiedAt: statusIncidentUpdates.notifiedAt,
    })
    .from(statusIncidentUpdates)
    .where(
      and(
        eqOp(statusIncidentUpdates.id, data.updateId as never),
        eqOp(statusIncidentUpdates.incidentId, data.incidentId as never)
      )
    )
    .limit(1)
  if (!update?.notifiedAt) return null
  const [row] = await db
    .select()
    .from(statusIncidents)
    .where(
      and(eqOp(statusIncidents.id, data.incidentId as never), isNullOp(statusIncidents.deletedAt))
    )
    .limit(1)
  if (!row) return null
  const links = await db
    .select({ componentId: statusIncidentComponents.componentId })
    .from(statusIncidentComponents)
    .where(eqOp(statusIncidentComponents.incidentId, row.id))
  return {
    incident: {
      id: row.id,
      kind: row.kind,
      title: row.title,
      status: update.status,
      impact: row.impact,
      scheduledStartAt: row.scheduledStartAt?.toISOString() ?? null,
      scheduledEndAt: row.scheduledEndAt?.toISOString() ?? null,
      startedAt: row.startedAt.toISOString(),
      componentIds: links.map((l) => l.componentId),
    },
    body: update.body,
  }
}

/**
 * Subscriber targets for the two status publish events (incident_created,
 * maintenance_scheduled) and for an incident update posted with "Notify
 * subscribers" (incident_updated; email only, no bell). Nothing goes out while
 * the page is unpublished. A
 * subscriber is notified iff (a) the portal lets them in (a private portal
 * turns some away), (b) they pass the page-level audience gate AND (c) they
 * can see at least one affected component (Status Product Spec §4). Email is additionally gated on the
 * workspace `emailsDisabled` switch and the per-principal notification
 * matrix (`status_incident`/email, which subsumes `emailMuted`); the in-app
 * notification ignores `emailsDisabled` (it's email-specific).
 *
 * Each email lists only the affected components its recipient can see, as
 * the public page shows them: a publish with the status the incident set on
 * each one, an update with each one's status as it stands.
 */
export async function getStatusSubscriberTargets(
  event: EventData,
  context: HookContext
): Promise<HookTarget[]> {
  let incident: StatusIncidentEventData
  // The update's body, for an update; a publish reads its first update below.
  let updateBody: string | null = null
  if (event.type === 'status.incident_updated') {
    const notified = await notifiedStatusUpdate(event.data)
    if (!notified) return []
    incident = notified.incident
    updateBody = notified.body
  } else if (
    event.type === 'status.incident_created' ||
    event.type === 'status.maintenance_scheduled'
  ) {
    incident = event.data.incident
    // Published without emailing subscribers: the event still goes to webhooks
    // and workflows, but no subscriber email or bell comes of it.
    if (incident.notifySubscribers === false) return []
  } else {
    return []
  }
  const isUpdate = updateBody !== null
  const affectedComponentIds = incident.componentIds

  const {
    statusComponents,
    statusIncidentComponents,
    statusIncidentUpdates,
    inArray: inArrayOp,
    eq: eqOp,
    asc: ascOp,
  } = await import('@/lib/server/db')
  const { componentPublicName, componentReadFilter } = await import('@/lib/server/policy/status')
  const { STATUS_COMPONENT_STATUS_LABELS, statusLifecycleLabel } =
    await import('@/lib/server/domains/status/status.labels')
  const { deriveViewerImpact } = await import('@/lib/server/domains/status/status.calc')
  const { getActiveSubscriptionsForComponents } =
    await import('@/lib/server/domains/status/status.subscription')
  const { isStatusAudienceGranted } = await import('@/lib/server/domains/status/status.audience')
  const { canViewStatusComponent } = await import('@/lib/server/policy/status')
  const { getStatusSettings } = await import('@/lib/server/domains/settings/settings.status')
  const { batchGenerateStatusUnsubscribeTokens } =
    await import('@/lib/server/domains/subscriptions/subscription.service')

  const settings = await getStatusSettings()

  // An unpublished page announces nothing: its links would lead nowhere.
  const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
  const { isStatusPagePublished } = await import('@/lib/shared/status-settings')
  if (!isStatusPagePublished({ statusPage: await isFeatureEnabled('statusPage') }, settings)) {
    return []
  }

  // Affected components (for the per-subscriber visibility check + email
  // body), each with the status this incident set on it. A component whose
  // link is gone (edited after publish) shows its live status instead.
  const affected = affectedComponentIds.length
    ? await db
        .select({
          id: statusComponents.id,
          name: componentPublicName(),
          segmentIds: statusComponents.segmentIds,
          liveStatus: statusComponents.status,
          linkedStatus: statusIncidentComponents.componentStatus,
        })
        .from(statusComponents)
        .leftJoin(
          statusIncidentComponents,
          and(
            eqOp(statusIncidentComponents.componentId, statusComponents.id),
            eqOp(statusIncidentComponents.incidentId, incident.id as never)
          )
        )
        .where(
          and(
            inArrayOp(statusComponents.id, affectedComponentIds as never),
            componentReadFilter('public')
          )
        )
    : []
  // With no live public service left, there is none to check readers
  // against, and finding none must not read as "no services" and reach every
  // page subscriber. An incident whose services are all hidden is not on the
  // status page (toPublicIncident), so it is never announced; someone who
  // followed it while it was on the page still hears how it ends, and no one
  // else does. One still on the page through a deleted service is told to
  // exactly the readers its page shows it to (pageOnly, below).
  let followersOnly = false
  let pageOnly = false
  if (affectedComponentIds.length > 0 && affected.length === 0) {
    const [onPage] = await db
      .select({ id: statusComponents.id })
      .from(statusComponents)
      .where(
        and(
          inArrayOp(statusComponents.id, affectedComponentIds as never),
          componentReadFilter('public', { includeDeleted: true })
        )
      )
      .limit(1)
    if (!onPage && !isUpdate) return []
    followersOnly = !onPage
    pageOnly = !!onPage
  }
  // Components the plan hides from the public page (past its cap, after the
  // grace) are left out of subscriber notifications the same way: never
  // listed, never followed. An incident on hidden components alone tells nobody.
  const { visibleStatusComponentIds } =
    await import('@/lib/server/domains/plan-limits/plan-limits.service')
  const planVisible = await visibleStatusComponentIds()
  const shownAffected =
    planVisible === null ? affected : affected.filter((c) => planVisible.includes(String(c.id)))
  if (affected.length > 0 && shownAffected.length === 0) return []
  const affectedById = new Map(shownAffected.map((c) => [String(c.id), c]))
  // In the order the incident lists them.
  const affectedInOrder = affectedComponentIds
    .map((id) => affectedById.get(String(id)))
    .filter((c): c is NonNullable<typeof c> => !!c)

  // The base subscriber pool (page-wide, overlapping an affected component, or
  // following this incident), with the components each person chose (null:
  // every affected one). A person with several subscriptions follows the
  // widest of them, and is told once.
  const subscriptions = (
    await getActiveSubscriptionsForComponents(
      affectedComponentIds as never,
      incident.id as StatusIncidentId
    )
  ).filter((s) => !followersOnly || s.scope === 'incident')
  if (subscriptions.length === 0) return []
  const chosenComponents = new Map<string, Set<string> | null>()
  for (const s of subscriptions) {
    const key = String(s.principalId)
    const prior = chosenComponents.get(key)
    if (s.scope !== 'components' || prior === null) chosenComponents.set(key, null)
    else chosenComponents.set(key, new Set([...(prior ?? []), ...s.componentIds]))
  }
  // A private portal keeps its status page from whoever it would turn away.
  const { principalsWithPortalAccess } =
    await import('@/lib/server/domains/settings/portal-access.recipients')
  const admitted = await principalsWithPortalAccess([...chosenComponents.keys()] as PrincipalId[])
  const principalIds = [...admitted]
  if (principalIds.length === 0) return []

  // Batch-load role/type + segments + email for each subscriber.
  const principals = await db
    .select({
      id: principal.id,
      role: principal.role,
      type: principal.type,
      email: user.email,
      contactEmail: principal.contactEmail,
      userId: principal.userId,
      blockedAt: principal.blockedAt,
    })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(inArray(principal.id, principalIds))

  const segmentRows = await db
    .select({ principalId: userSegments.principalId, segmentId: userSegments.segmentId })
    .from(userSegments)
    .where(inArray(userSegments.principalId, principalIds))
  const segmentsByPrincipal = new Map<string, Set<SegmentId>>()
  for (const row of segmentRows) {
    const key = String(row.principalId)
    const set = segmentsByPrincipal.get(key) ?? new Set<SegmentId>()
    set.add(row.segmentId as SegmentId)
    segmentsByPrincipal.set(key, set)
  }

  // The incident's own page shows it to a reader by the rule below
  // (getPublicStatusIncident); an update must not link a page its reader
  // finds missing, as a follower does once every service is hidden.
  const { getComponentLinksForIncidents, publicIncidentLinks } =
    await import('@/lib/server/domains/status/status.projection')
  const pageLinks =
    isUpdate || pageOnly
      ? await getComponentLinksForIncidents([incident.id as StatusIncidentId])
      : []

  // Eligible = passes page gate AND can see ≥1 affected component it follows
  // (any, for a whole-page subscriber; one it chose, otherwise). A subscriber
  // who chose only components they can no longer see isn't told about the
  // rest. The visible subset is kept: it is the component list that
  // recipient's email may show (the page hides the rest from them, so the
  // email must too), and the impact they are told is the one the page shows
  // them, worked out from that subset.
  const eligible = principals.flatMap((p) => {
    const actor: Actor = {
      principalId: p.id,
      role: (p.role ?? null) as Actor['role'],
      principalType: p.type as Actor['principalType'],
      segmentIds: segmentsByPrincipal.get(String(p.id)) ?? new Set(),
    }
    if (!isStatusAudienceGranted(actor, settings)) return []
    const visibleAffected = affectedInOrder.filter((c) =>
      canViewStatusComponent(actor, { segmentIds: c.segmentIds })
    )
    const chosen = chosenComponents.get(String(p.id))
    const followed = chosen
      ? visibleAffected.filter((c) => chosen.has(String(c.id)))
      : visibleAffected
    if (affected.length > 0 && followed.length === 0) return []
    const impact = deriveViewerImpact(
      incident.impact as StatusIncidentImpact,
      visibleAffected.map((c) => c.linkedStatus ?? c.liveStatus),
      // Partial against every affected component, hidden ones included, as
      // the page works it out (toPublicIncident).
      visibleAffected.length < affected.length
    )
    // A publish on a live service reaches only those who see a service on
    // the page, so the page shows them the incident.
    const pageShowsIncident =
      (!isUpdate && !pageOnly) || publicIncidentLinks(pageLinks, actor, planVisible).length > 0
    if (pageOnly && !pageShowsIncident) return []
    return [{ ...p, visibleAffected, impact, pageShowsIncident }]
  })
  if (eligible.length === 0) return []

  const targets: HookTarget[] = []
  const incidentUrl = sectionUrl('status', `/status/${incident.id}`, hookOrigins(context))

  // The publish payload doesn't carry the first update body; fetch the
  // earliest update (the one written at create time) for the email body.
  let body = updateBody
  if (body === null) {
    const [firstUpdate] = await db
      .select({ body: statusIncidentUpdates.body })
      .from(statusIncidentUpdates)
      .where(eqOp(statusIncidentUpdates.incidentId, incident.id as never))
      .orderBy(ascOp(statusIncidentUpdates.createdAt), ascOp(statusIncidentUpdates.id))
      .limit(1)
    body = firstUpdate?.body ?? ''
  }

  // An update shows each service as it stands: once resolved, the status the
  // incident set on it no longer holds.
  const affectedForEmail = (components: typeof affectedInOrder) =>
    components.map((c) => {
      const status = isUpdate ? c.liveStatus : (c.linkedStatus ?? c.liveStatus)
      return { name: c.name, status: STATUS_COMPONENT_STATUS_LABELS[status], statusKey: status }
    })

  // In-app notification targets (all eligible; ignores emailsDisabled), one
  // per impact, since the notification carries the impact its recipients see.
  // An update is told by email only. A contact subscribed by email alone has
  // no account to sign in to, so no bell.
  const principalIdsByImpact = new Map<StatusIncidentImpact, PrincipalId[]>()
  for (const p of isUpdate ? [] : eligible.filter((e) => e.userId !== null)) {
    const ids = principalIdsByImpact.get(p.impact) ?? []
    ids.push(p.id as PrincipalId)
    principalIdsByImpact.set(p.impact, ids)
  }
  for (const [impact, ids] of principalIdsByImpact) {
    targets.push({
      type: 'notification',
      target: { principalIds: ids },
      config: {
        eventType: event.type,
        incidentId: incident.id,
        incidentTitle: incident.title,
        incidentUrl,
        kind: incident.kind,
        impact,
        statusLabel: statusLifecycleLabel(incident.status),
      },
    })
  }

  // Email targets — gated by emailsDisabled + per-principal notification matrix.
  if (!settings.emailsDisabled) {
    // One email per address: someone who subscribed by email and later
    // signed up holds two principals with the same address. The account's
    // subscription is the one that speaks for it.
    const byAddress = new Map<string, (typeof eligible)[number] & { to: ContactEmail }>()
    for (const p of eligible) {
      const to = contactRecipientFrom({ accountEmail: p.email, contactEmail: p.contactEmail })
      if (!to) continue
      const key = to.toLowerCase()
      const held = byAddress.get(key)
      if (!held || (held.userId === null && p.userId !== null)) byAddress.set(key, { ...p, to })
    }
    // A blocked person gets no automated email (the email hook skips them
    // too, for a block that lands after queueing), so they are no target and
    // the stored "emailed N subscribers" leaves them out. Dropped after the
    // one-per-address choice: a blocked account still speaks for its address.
    const withEmail = [...byAddress.values()].filter((p) => p.blockedAt === null)
    if (withEmail.length > 0) {
      const prefsMap = await batchGetNotificationPreferences(
        withEmail.map((p) => p.id as PrincipalId)
      )
      const emailable = withEmail.filter((p) => {
        const prefs = prefsMap.get(p.id as PrincipalId)
        return prefs ? shouldNotify(prefs, 'status_incident', 'email') : true
      })
      if (emailable.length > 0) {
        const [tokenMap, sender] = await Promise.all([
          batchGenerateStatusUnsubscribeTokens(emailable.map((p) => p.id as PrincipalId)),
          surfaceSender('status'),
        ])
        for (const p of emailable) {
          targets.push(
            emailTarget(
              { principalId: p.id as PrincipalId, email: p.to },
              `${context.portalBaseUrl}/unsubscribe?token=${tokenMap.get(p.id as PrincipalId)}`,
              {
                eventType: event.type,
                workspaceName: context.workspaceName,
                logoUrl: context.logoUrl ?? undefined,
                // Only an account has preferences to open.
                preferencesUrl:
                  p.userId !== null ? `${context.portalBaseUrl}/settings/preferences` : undefined,
                incidentTitle: incident.title,
                incidentUrl: p.pageShowsIncident ? incidentUrl : null,
                impact: p.impact,
                statusLabel: statusLifecycleLabel(incident.status),
                incidentStatus: incident.status,
                body,
                affectedComponents: affectedForEmail(p.visibleAffected),
                scheduledStartLabel: incident.scheduledStartAt
                  ? formatStatusDate(incident.scheduledStartAt)
                  : null,
                scheduledEndLabel: incident.scheduledEndAt
                  ? formatStatusDate(incident.scheduledEndAt)
                  : null,
                scheduledStartAt: incident.scheduledStartAt ?? null,
                scheduledEndAt: incident.scheduledEndAt ?? null,
                ...sender,
              }
            )
          )
        }
      }
    }
  }

  return targets
}

/** ISO string → "July 12, 2026 at 02:00 UTC" for maintenance-window emails,
 *  on the 24-hour clock the status page uses. */
function formatStatusDate(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
    timeZoneName: 'short',
  })
}

// ============================================================================
// Webhook Targets
// ============================================================================

/**
 * Whether a webhook subscription matches an event. The board filter applies
 * only to board-bearing events (post/comment); conversation/message events
 * have no board and match on event-type subscription alone, so a webhook with
 * a board filter still receives the conversation events it subscribed to.
 */
export function webhookSubscriptionMatches(
  webhook: { events: string[]; boardIds: string[] | null },
  event: EventData
): boolean {
  if (!webhook.events.includes(event.type)) return false
  const boardIds = extractBoardIds(event)
  if (webhook.boardIds && webhook.boardIds.length > 0 && boardIds.length > 0) {
    if (!boardIds.some((id) => webhook.boardIds!.includes(id))) return false
  }
  return true
}

// WO-18: webhook target resolution moved to resolvers/webhook.resolver.ts
// (getWebhookTargets deleted here). webhookSubscriptionMatches + extractBoardIds
// stay — they are exported/tested and reused by the webhook resolver's logic.

/**
 * Extract board ID(s) from event data.
 * Returns multiple IDs for merge events (duplicate + canonical may be on different boards).
 */
function extractBoardIds(event: EventData): string[] {
  if ('post' in event.data) {
    return [event.data.post.boardId]
  }
  // post.merged / post.unmerged events have both duplicatePost and canonicalPost
  if (event.type === 'post.merged' || event.type === 'post.unmerged') {
    const data = event.data as PostMergedPayload | PostUnmergedPayload
    const ids = new Set([
      'duplicatePost' in data ? data.duplicatePost.boardId : data.post.boardId,
      'canonicalPost' in data ? data.canonicalPost.boardId : data.formerCanonicalPost.boardId,
    ])
    return [...ids]
  }
  return []
}
