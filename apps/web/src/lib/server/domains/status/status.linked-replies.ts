/**
 * The one reply to every conversation linked to an incident, sent when it
 * resolves (`status.conversation-links.ts` holds the links and the planned
 * reply).
 *
 * - **When.** A posted incident schedules it on the transaction that resolves
 *   it (`applyIncidentUpdate`), so it exists exactly when the resolve
 *   commits. A Not posted incident that recovers on its own schedules it a
 *   resume window later: a Down inside the window resumes the incident, and
 *   the run then finds it open and sends nothing. A Down inside the window
 *   that opens a new incident instead (the monitor changed group) takes the
 *   waiting links with it, so they are answered when that one ends. A
 *   dismissed incident sends nothing.
 * - **Once per conversation.** Each link is claimed by compare-and-set and
 *   its message carries the link id (`statusIncidentLinkId`). A run that
 *   finds a claim it lost track of (a crash between the send and the stamp)
 *   finds that message and stamps the link sent instead of sending again.
 * - **Through the inbox's own send.** The reply is an agent reply by the
 *   teammate who last wrote it (`sendAgentMessage`): it reaches the customer
 *   on the conversation's channel, is translated into the customer's language
 *   when inbox translation is on (a translation that fails is that
 *   conversation's failure, never an untranslated send), and the teammate's
 *   own conversation scope applies.
 * - **Closed conversations** are skipped: a reply would reopen them.
 */
import type {
  ConversationId,
  ConversationMessageId,
  PrincipalId,
  StatusIncidentConversationId,
  UserId,
} from '@quackback/ids'
import {
  and,
  conversationMessages,
  conversations,
  db,
  eq,
  lt,
  or,
  principal,
  sql,
  statusIncidentConversations,
  statusIncidents,
  statusMonitorDowntimes,
  user,
  type Transaction,
} from '@/lib/server/db'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { getMainLanguage } from '@/lib/server/domains/settings/settings.service'
import { teammateLanguageOf } from '@/lib/server/domains/settings/teammate-language'
import { logger } from '@/lib/server/logger'
import { conversationFilter } from '@/lib/server/policy/conversations'
import type { Actor, Role } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isNotFoundError } from '@/lib/shared/errors'
import { DEFAULT_LOCALE, normalizeLocale, type SupportedLocale } from '@/lib/shared/i18n'
import { linksOf, plannedReplyOf, type LinkTarget } from './status.conversation-links'

const log = logger.child({ component: 'status-linked-replies' })

export const LINKED_REPLIES_QUEUE = 'status-linked-replies'
export const LINKED_REPLIES_ATTEMPTS = 3

/** How long a claimed send may go unstamped before another run takes it over. */
export const LINKED_REPLY_CLAIM_MS = 10 * 60_000

/** Why a linked conversation got no reply. */
export type LinkedReplyError =
  'closed' | 'author_unavailable' | 'not_visible' | 'translation_failed' | 'send_failed'

/** A claim old enough to take over: its run died or lost track of it. */
function stale(now: Date) {
  return and(
    eq(statusIncidentConversations.replyState, 'sending'),
    lt(statusIncidentConversations.replyClaimedAt, new Date(now.getTime() - LINKED_REPLY_CLAIM_MS))
  )
}

/**
 * The language a teammate writes in, for the default reply they are the
 * author of, or the workspace's default when the app does not have it.
 * The send translates from it, the same way it treats a reply they type.
 */
export async function linkerLocale(principalId: PrincipalId): Promise<SupportedLocale> {
  const [row] = await db
    .select({ preferredLanguage: user.preferredLanguage, detectedLocale: user.detectedLocale })
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
  return (
    normalizeLocale(await teammateLanguageOf(row)) ??
    normalizeLocale(await getMainLanguage()) ??
    DEFAULT_LOCALE
  )
}

function payloadOf(target: LinkTarget): Record<string, string> {
  return 'incidentId' in target
    ? { incidentId: target.incidentId }
    : { downtimeId: target.downtimeId }
}

/**
 * Queue the reply on the caller's transaction when the target has links
 * waiting for it. `key` names the resolve, so a retried resolve queues
 * nothing new and a resolve after a reopen queues its own run.
 */
export async function scheduleLinkedReplies(
  tx: Transaction,
  target: LinkTarget,
  options: { key: string; runAt?: Date }
): Promise<void> {
  const [waiting] = await tx
    .select({ id: statusIncidentConversations.id })
    .from(statusIncidentConversations)
    .where(and(linksOf(target), eq(statusIncidentConversations.replyState, 'pending')))
    .limit(1)
  if (!waiting) return
  await enqueueJob({
    queue: LINKED_REPLIES_QUEUE,
    payload: payloadOf(target),
    dedupeKey: options.key,
    runAt: options.runAt,
    maxAttempts: LINKED_REPLIES_ATTEMPTS,
    executor: tx,
  })
}

/**
 * Send the failed replies again, as `by`, who becomes the planned reply's
 * author. For the incident page's Send again; only once the target is
 * settled.
 */
export async function retryLinkedReplies(
  target: LinkTarget,
  by: PrincipalId
): Promise<{ ok: true; queued: number } | { ok: false; reason: 'not_resolved' }> {
  if (!(await isSettled(target))) return { ok: false, reason: 'not_resolved' }
  const now = new Date()
  return db.transaction(async (tx) => {
    const reset = await tx
      .update(statusIncidentConversations)
      .set({ replyState: 'pending', replyError: null, replyClaimedAt: null, updatedAt: now })
      .where(
        and(linksOf(target), or(eq(statusIncidentConversations.replyState, 'failed'), stale(now)))
      )
      .returning({ id: statusIncidentConversations.id })
    if (reset.length === 0) return { ok: true as const, queued: 0 }
    if ('incidentId' in target) {
      await tx
        .update(statusIncidents)
        .set({ conversationReplyBy: by })
        .where(eq(statusIncidents.id, target.incidentId))
      await tx
        .update(statusMonitorDowntimes)
        .set({ conversationReplyBy: by })
        .where(eq(statusMonitorDowntimes.incidentId, target.incidentId))
    } else {
      await tx
        .update(statusMonitorDowntimes)
        .set({ conversationReplyBy: by })
        .where(eq(statusMonitorDowntimes.id, target.downtimeId))
    }
    await scheduleLinkedReplies(tx, target, { key: `retry:${now.getTime()}:${by}` })
    return { ok: true as const, queued: reset.length }
  })
}

/**
 * Whether the target has ended the way that sends the reply: a posted
 * incident resolved (and not deleted), or a Not posted incident recovered on
 * its own and still ended. A Not posted incident posted since waits for its
 * incident.
 */
export async function isSettled(target: LinkTarget): Promise<boolean> {
  if ('incidentId' in target) {
    const [row] = await db
      .select({ id: statusIncidents.id })
      .from(statusIncidents)
      .where(
        and(
          eq(statusIncidents.id, target.incidentId),
          eq(statusIncidents.kind, 'incident'),
          sql`${statusIncidents.resolvedAt} IS NOT NULL`,
          sql`${statusIncidents.deletedAt} IS NULL`
        )
      )
    return !!row
  }
  const [row] = await db
    .select({
      state: statusMonitorDowntimes.state,
      endedAt: statusMonitorDowntimes.endedAt,
      endReason: statusMonitorDowntimes.endReason,
      incidentId: statusMonitorDowntimes.incidentId,
    })
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, target.downtimeId))
  if (!row) return false
  if (row.state === 'posted' && row.incidentId) return isSettled({ incidentId: row.incidentId })
  return row.state === 'not_posted' && row.endedAt !== null && row.endReason === 'recovered'
}

/** The teammate the reply is sent as, with the authority they hold now; null when they can no longer reply. */
async function loadAuthor(principalId: PrincipalId | null): Promise<{
  actor: Actor
  agent: { principalId: PrincipalId; displayName: string | null; avatarUrl: string | null }
  userId: UserId
} | null> {
  if (!principalId) return null
  const [row] = await db
    .select({
      id: principal.id,
      role: principal.role,
      type: principal.type,
      userId: principal.userId,
      displayName: principal.displayName,
      avatarUrl: principal.avatarUrl,
      userName: user.name,
      userImage: user.image,
    })
    .from(principal)
    .leftJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
  if (!row?.userId || row.type !== 'user') return null
  if (row.role !== 'admin' && row.role !== 'member') return null
  const [{ permissionsForPrincipal }, { segmentIdsForPrincipal }] = await Promise.all([
    import('@/lib/server/policy/permissions'),
    import('@/lib/server/domains/segments/segment-membership.service'),
  ])
  const role = row.role as Role
  const permissions = await permissionsForPrincipal(row.id, role)
  if (
    !permissions.has(PERMISSIONS.CONVERSATION_REPLY) ||
    !permissions.has(PERMISSIONS.CONVERSATION_VIEW)
  )
    return null
  return {
    actor: {
      principalId: row.id,
      role,
      principalType: 'user',
      segmentIds: await segmentIdsForPrincipal(row.id),
      permissions,
    },
    agent: {
      principalId: row.id,
      displayName: row.userName ?? row.displayName,
      avatarUrl: row.userImage ?? row.avatarUrl,
    },
    userId: row.userId,
  }
}

/** Claim a waiting link, or one whose claim went stale. */
async function claim(id: StatusIncidentConversationId, now: Date): Promise<boolean> {
  const claimed = await db
    .update(statusIncidentConversations)
    .set({ replyState: 'sending', replyClaimedAt: now, updatedAt: now })
    .where(
      and(
        eq(statusIncidentConversations.id, id),
        or(eq(statusIncidentConversations.replyState, 'pending'), stale(now))
      )
    )
    .returning({ id: statusIncidentConversations.id })
  return claimed.length > 0
}

async function settle(
  id: StatusIncidentConversationId,
  outcome:
    | { state: 'sent'; messageId: ConversationMessageId; at: Date }
    | { state: 'failed' | 'skipped'; error: LinkedReplyError }
): Promise<void> {
  await db
    .update(statusIncidentConversations)
    .set(
      outcome.state === 'sent'
        ? {
            replyState: 'sent',
            replyMessageId: outcome.messageId,
            repliedAt: outcome.at,
            replyError: null,
            updatedAt: new Date(),
          }
        : { replyState: outcome.state, replyError: outcome.error, updatedAt: new Date() }
    )
    .where(eq(statusIncidentConversations.id, id))
}

/** The reply a lost claim already sent, found by its link id. */
async function sentBefore(
  conversationId: ConversationId,
  linkId: StatusIncidentConversationId
): Promise<{ id: ConversationMessageId; createdAt: Date } | null> {
  const [row] = await db
    .select({ id: conversationMessages.id, createdAt: conversationMessages.createdAt })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        sql`${conversationMessages.metadata}->>'statusIncidentLinkId' = ${linkId}`
      )
    )
    .limit(1)
  return row ?? null
}

export interface LinkedRepliesResult {
  sent: number
  failed: number
  skipped: number
}

/**
 * Send the planned reply to each of the target's links still waiting for it.
 * Nothing is sent while the target is open; links that are sent, failed or
 * skipped are left as they are.
 */
export async function sendLinkedReplies(target: LinkTarget): Promise<LinkedRepliesResult> {
  const result: LinkedRepliesResult = { sent: 0, failed: 0, skipped: 0 }
  if (!(await isSettled(target))) return result
  const planned = await plannedReplyOf(target)
  if (!planned) return result

  const now = new Date()
  const waiting = await db
    .select({
      id: statusIncidentConversations.id,
      conversationId: statusIncidentConversations.conversationId,
    })
    .from(statusIncidentConversations)
    .where(
      and(linksOf(target), or(eq(statusIncidentConversations.replyState, 'pending'), stale(now)))
    )
    .orderBy(statusIncidentConversations.createdAt)
  if (waiting.length === 0) {
    await followUpLiveClaims(target)
    return result
  }

  const author = await loadAuthor(planned.by)
  const [{ sendAgentMessage }, translation] = await Promise.all([
    import('@/lib/server/domains/conversation/conversation.service'),
    import('@/lib/server/domains/conversation/conversation-translation.service'),
  ])

  for (const link of waiting) {
    if (!(await claim(link.id, new Date()))) continue
    const already = await sentBefore(link.conversationId, link.id)
    if (already) {
      await settle(link.id, { state: 'sent', messageId: already.id, at: already.createdAt })
      result.sent += 1
      continue
    }
    if (!author) {
      await settle(link.id, { state: 'failed', error: 'author_unavailable' })
      result.failed += 1
      continue
    }

    // An assignment can change after the plan was written. Check the author's
    // row scope before even loading translation context, as well as at send.
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, link.conversationId), conversationFilter(author.actor)))
    if (!conversation) {
      await settle(link.id, { state: 'failed', error: 'not_visible' })
      result.failed += 1
      continue
    }
    if (conversation.status === 'closed') {
      await settle(link.id, { state: 'skipped', error: 'closed' })
      result.skipped += 1
      continue
    }

    let content = planned.body
    let contentJson: import('@/lib/shared/db-types').TiptapContent | null = null
    let translatedFrom: import('@/lib/shared/db-types').TranslatedFromMetadata | undefined
    try {
      const resolved = await translation.resolveOutgoingReplyTranslation({
        conversationId: conversation.id,
        content,
        contentJson,
        teammateUserId: author.userId,
        context: await translation.translationContextOf(conversation),
      })
      content = resolved.content
      contentJson = resolved.contentJson
      translatedFrom = resolved.translatedFrom
    } catch (err) {
      // Only a conversation a teammate turned translation on for waits for it.
      if (conversation.translationEnabled) {
        log.warn({ err, link_id: link.id }, 'linked reply translation failed; not sent')
        await settle(link.id, { state: 'failed', error: 'translation_failed' })
        result.failed += 1
        continue
      }
      log.warn({ err, link_id: link.id }, 'linked reply translation failed; sending the original')
    }

    try {
      const sent = await sendAgentMessage(
        conversation.id,
        content,
        author.agent,
        author.actor,
        undefined,
        contentJson,
        { statusIncidentLinkId: link.id, ...(translatedFrom ? { translatedFrom } : {}) }
      )
      await settle(link.id, {
        state: 'sent',
        messageId: sent.message.id as ConversationMessageId,
        at: new Date(sent.message.createdAt),
      })
      result.sent += 1
    } catch (err) {
      const error: LinkedReplyError = isNotFoundError(err) ? 'not_visible' : 'send_failed'
      log.warn({ err, link_id: link.id, error }, 'linked reply not sent')
      // A send that wrote its message before failing is sent.
      const landed = await sentBefore(link.conversationId, link.id)
      if (landed) {
        await settle(link.id, { state: 'sent', messageId: landed.id, at: landed.createdAt })
        result.sent += 1
      } else {
        await settle(link.id, { state: 'failed', error })
        result.failed += 1
      }
    }
  }
  if (result.sent + result.failed + result.skipped > 0) log.info(result, 'linked replies sent')
  await followUpLiveClaims(target)
  return result
}

/**
 * A claim still live when a run ends belongs to a run that died or lost
 * track of it (a crash between the send and the stamp). Queue another run
 * for when it goes stale, so it is settled from its message or sent; the
 * job's own retries come too soon for that.
 */
async function followUpLiveClaims(target: LinkTarget): Promise<void> {
  const [row] = await db
    .select({
      oldest: sql<Date | string | null>`min(${statusIncidentConversations.replyClaimedAt})`,
    })
    .from(statusIncidentConversations)
    .where(and(linksOf(target), eq(statusIncidentConversations.replyState, 'sending')))
  if (!row?.oldest) return
  const runAt = new Date(new Date(row.oldest).getTime() + LINKED_REPLY_CLAIM_MS + 5_000)
  const id = 'incidentId' in target ? target.incidentId : target.downtimeId
  await enqueueJob({
    queue: LINKED_REPLIES_QUEUE,
    payload: payloadOf(target),
    dedupeKey: `followup:${id}:${runAt.getTime()}`,
    runAt,
    maxAttempts: LINKED_REPLIES_ATTEMPTS,
  })
}
