/**
 * Notification hook handler.
 * Creates in-app notifications for subscribers when events occur.
 *
 * Unlike email hooks (one per subscriber), this handler receives all
 * subscriber IDs at once and batch inserts for efficiency.
 */

import type { HookHandler, HookResult } from '../hook-types'
import {
  isModerationDecisionEventType,
  type EventData,
  type EventPostMentionedData,
} from '../types'
import { createNotificationsBatch } from '@/lib/server/domains/notifications/notification.service'
import type { CreateNotificationInput, NotificationType } from '@/lib/server/domains/notifications'
import type { PrincipalId, PostId, PostCommentId, ConversationMessageId } from '@quackback/ids'
import { truncate, isRetryableError } from '../hook-utils'
import { logger } from '@/lib/server/logger'
import { HANDOFF_REASON_LABELS } from '@/lib/shared/conversation/types'
import {
  batchGetNotificationPreferences,
  type NotificationPreferencesData,
} from '@/lib/server/domains/subscriptions/subscription.service'
import { shouldNotify } from '@/lib/server/domains/subscriptions/notification-matrix'
import {
  isMonitorAlertEvent,
  monitorAlertHeadline,
  monitorAlertStatusLine,
  utcClock,
  type MonitorAlert,
} from '@/lib/shared/status-monitor-alert'

const log = logger.child({ component: 'notification' })

/**
 * Target for notification hooks - contains all member IDs to notify
 */
export interface NotificationTarget {
  principalIds: PrincipalId[]
}

/**
 * Config for notification hooks - event-specific context
 */
export interface NotificationConfig {
  postId?: PostId
  postTitle?: string
  boardSlug?: string
  postUrl?: string
  commentId?: PostCommentId
  previousStatus?: string
  newStatus?: string
  commenterName?: string
  commentPreview?: string
  isTeamMember?: boolean
  // conversation.assigned (WO-3 slice 1)
  conversationId?: string
  assignedAgentPrincipalId?: string | null
  // ticket.assigned (WO-3 slice 1) — assignedPrincipalId is the direct
  // assignee; any other recipient in the target is a team member.
  ticketId?: string
  assignedPrincipalId?: string | null
  // assistant.handed_off (WO-3 slice 1)
  reason?: string
  // conversation.note_mentioned (WO-3 slice 3)
  conversationMessageId?: string
  authorName?: string
  /** ticket.replied: the author as the requester's thread names them, for their row. */
  requesterAuthorName?: string
  // post.mentioned: who mentioned the recipient, resolved by getMentionTargets
  mentionerName?: string | null
  // post.approved / post.rejected / comment.approved / comment.rejected,
  // resolved by getModerationDecisionTargets
  decision?: 'approved' | 'rejected'
  item?: 'post' | 'comment'
  preview?: string
  // ticket.status_changed (WO-3 slice 4) — labels resolved by the target
  // resolver (getTicketStatusChangedTargets), never carried on the event
  // payload itself.
  title?: string
  stageLabel?: string
  previousStageLabel?: string | null
  // ticket.status_changed: a close with no public stage (stageLabel is then English 'Closed').
  closedGeneric?: boolean
  // ticket.status_changed + ticket.replied (watchers): lets buildNotifications
  // mark the requester's row portal-audience and everyone else's admin.
  requesterPrincipalId?: string | null
  // ticket.status_changed + ticket.replied (ticket sharing): every customer
  // recipient — the requester and anyone the ticket was shared with — whose
  // row opens the portal thread. Absent on rows queued before sharing, where
  // the requester alone is the customer.
  portalPrincipalIds?: string[]
  // message.created (WO-3 slice 5) — read back out by the anti-spam presence
  // gate in run(), below.
  isFirstMessage?: boolean
  // message.created: the conversation is still closed after this customer
  // message (a button tap answering a block posted after the close). It
  // shows in no one's open inbox, so the presence gate cannot assume an
  // online teammate sees it live.
  stillClosed?: boolean
  // ticket.external_status_changed — the link row's display reference plus the
  // provider's status/transition, resolved by getTicketExternalStatusChangedTargets.
  reference?: string | null
  externalStatus?: string
  transition?: 'closed' | 'reopened' | null
  // ticket.due_soon / ticket.overdue: the due date the alert is about (ISO);
  // the ticket's title rides `title` above.
  dueAt?: string
  // status.monitor_*: the alert as read when the event was resolved
  // (getMonitorAlertTargets), worded again in the reader's language.
  monitorAlert?: MonitorAlert
}

/**
 * The same anti-spam gate as the new-message team bell below, for a customer
 * message on a ticket's conversation (`ticket.replied` sent by the visitor).
 * Every message in a live chat signals it, and the ticket's watchers are its
 * team bell on a pair (the conversation bell is held back there), so without
 * this each message would bell every watching teammate. While one of the
 * watching teammates is around (a live inbox, not set to Away) they see it
 * live and no teammate is belled; an unreadable presence store counts as
 * someone around. Only teammates are held back: the requester's own row, and
 * a teammate's reply (news for everyone watching), always go out.
 */
async function gateCustomerTicketReply(
  event: EventData,
  principalIds: NotificationTarget['principalIds'],
  cfg: NotificationConfig
): Promise<NotificationTarget['principalIds']> {
  if (event.type !== 'ticket.replied' || event.data.senderType !== 'visitor') return principalIds
  if (!principalIds || principalIds.length === 0) return principalIds
  const requester = cfg.requesterPrincipalId ?? event.data.requesterPrincipalId ?? null
  const teammates = principalIds.filter((id) => id !== requester)
  if (teammates.length === 0) return principalIds
  const { readAvailableAgentIds } = await import('@/lib/server/realtime/presence')
  const online = await readAvailableAgentIds()
  const someoneAround = online === null || teammates.some((id) => online.includes(id))
  return someoneAround ? principalIds.filter((id) => id === requester) : principalIds
}

export const notificationHook: HookHandler = {
  async run(event: EventData, target: unknown, config: unknown): Promise<HookResult> {
    const cfg = config as NotificationConfig
    const principalIds = await gateCustomerTicketReply(
      event,
      (target as NotificationTarget).principalIds,
      cfg
    )

    if (!principalIds || principalIds.length === 0) {
      return { success: true }
    }

    // Anti-spam gate for the new-message team bell (WO-3 slice 5): only ping
    // on the first message of a conversation, or when none of the recipients
    // is around to see it live (a live inbox and not set to Away). The
    // recipients are already cut to the teammates whose scope holds the
    // conversation, so an agent online who
    // cannot see it never silences the ones who can. An unreadable presence
    // store counts as someone online, so an outage cannot ping everyone on
    // every message. This is a deliberate skew from notifyVisitorMessage's own
    // (request-time) presence check for the offline email — never unified.
    if (event.type === 'message.created' && !cfg.isFirstMessage && !cfg.stillClosed) {
      const { readAvailableAgentIds } = await import('@/lib/server/realtime/presence')
      const online = await readAvailableAgentIds()
      if (online === null) return { success: true }
      const onlineSet = new Set(online)
      if (principalIds.some((id) => onlineSet.has(id))) return { success: true }
    }

    log.debug(
      { event_type: event.type, member_count: principalIds.length },
      'creating notifications'
    )

    try {
      const notifications = buildNotifications(event, principalIds, cfg)

      if (notifications.length === 0) {
        return { success: true }
      }

      // Filter by the per-type x per-channel preference matrix. Batch-load
      // prefs for the distinct principals in the built notifications (may be
      // a subset of `principalIds` for events with duplicate targets).
      const distinctPrincipalIds = [...new Set(notifications.map((n) => n.principalId))]
      const prefsMap = await batchGetNotificationPreferences(distinctPrincipalIds)
      const filtered = filterByInAppPreference(notifications, prefsMap)

      if (filtered.length === 0) {
        return { success: true }
      }

      const ids = await createNotificationsBatch(filtered)

      // The notifiedAt watermark for an internal-note @-mention lives on the
      // conversation domain's own mention rows, not on the notification row
      // itself — stamp it only AFTER the batch above actually landed. It is
      // deliberately best-effort: the notification hook is NOT idempotency-
      // claimed (process.ts calls run() without claiming; only per-hook claims
      // exist, e.g. webhook.ts), and createNotificationsBatch has no dedup key,
      // so if this stamp threw a retryable error the whole hook would retry and
      // re-insert duplicate chat_mention rows. Swallowing a stamp failure keeps
      // the same end-state the original synchronous code had on failure (rows
      // inserted, left un-watermarked) without the double-insert.
      if (event.type === 'conversation.note_mentioned') {
        try {
          const { markConversationMentionsNotified } =
            await import('@/lib/server/domains/conversation/sync-conversation-mentions')
          await markConversationMentionsNotified(
            event.data.conversationMessageId as ConversationMessageId,
            filtered.map((n) => n.principalId)
          )
        } catch (err) {
          log.warn(
            { err, conversation_message_id: event.data.conversationMessageId },
            'failed to stamp note-mention notifiedAt watermark (notifications already sent)'
          )
        }
      }

      log.info({ event_type: event.type, count: ids.length }, 'notifications created')
      return {
        success: true,
        externalId: ids[0], // Return first ID as representative
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error'
      log.error({ err: error, event_type: event.type }, 'failed to create notifications')
      return {
        success: false,
        error: errorMsg,
        shouldRetry: isRetryableError(error),
      }
    }
  },
}

/** The stored English title of a moderation-decision bell (the portal words it again). */
function moderationDecisionTitle(
  item: 'post' | 'comment',
  decision: 'approved' | 'rejected'
): string {
  if (item === 'comment') {
    return decision === 'approved' ? 'Your comment is now public' : 'Your comment was not published'
  }
  return decision === 'approved' ? 'Your post is now public' : 'Your post was not published'
}

/**
 * Build notification inputs for all subscribers based on event type
 */
function buildNotifications(
  event: EventData,
  principalIds: PrincipalId[],
  config: NotificationConfig
): CreateNotificationInput[] {
  const { postId, postTitle, boardSlug, postUrl } = config

  if (event.type === 'post.status_changed') {
    const { previousStatus, newStatus, commentId, commenterName, commentPreview } = config
    // A comment posted with the change rides on this one notice, so its
    // follower is told once, with the team's words.
    const body = commentPreview
      ? truncate(`${commenterName}: ${commentPreview}`, 150)
      : `"${postTitle}" moved from ${previousStatus} to ${newStatus}`
    return principalIds.map((principalId) => ({
      principalId,
      type: 'post_status_changed' as NotificationType,
      title: `Status changed to ${newStatus}`,
      body,
      postId,
      ...(commentId ? { commentId } : {}),
      metadata: {
        postTitle,
        boardSlug,
        postUrl,
        previousStatus,
        newStatus,
        ...(commentPreview ? { commenterName, commentPreview } : {}),
      },
    }))
  }

  if (event.type === 'comment.created') {
    const { commentId, commenterName, commentPreview, isTeamMember } = config
    const title = isTeamMember ? `${commenterName} (team) commented` : `${commenterName} commented`
    // commentPreview is already HTML-stripped and truncated (200 chars) in targets.ts
    const body = truncate(commentPreview ?? '', 150)

    return principalIds.map((principalId) => ({
      principalId,
      type: 'comment_created' as NotificationType,
      title,
      body,
      postId,
      commentId,
      metadata: {
        postTitle,
        boardSlug,
        postUrl,
        commenterName,
        commentPreview,
        isTeamMember,
        actorName: commenterName,
      },
    }))
  }

  if (event.type === 'changelog.published') {
    const changelogConfig = config as Record<string, unknown>
    const changelogTitle = (changelogConfig.changelogTitle as string) ?? 'New update'
    const body = truncate((changelogConfig.contentPreview as string) ?? '', 150)

    return principalIds.map((principalId) => ({
      principalId,
      type: 'changelog_published' as NotificationType,
      title: `New update: ${changelogTitle}`,
      body,
      metadata: {
        changelogId: changelogConfig.changelogId,
        changelogTitle,
        changelogUrl: changelogConfig.changelogUrl,
        contentPreview: changelogConfig.contentPreview,
      },
    }))
  }

  if (event.type === 'post.mentioned') {
    const data = event.data as EventPostMentionedData
    // A service actor's displayName is its event source ('api', 'mcp'), not a name.
    const actorName =
      config.mentionerName?.trim() ||
      (event.actor.type === 'user' ? event.actor.displayName?.trim() : undefined) ||
      'Anonymous user'
    // principalIds is always a single-element array for post.mentioned (target resolver builds it that way).
    return principalIds.map((principalId) => ({
      principalId,
      type: 'post_mentioned' as NotificationType,
      title: `${actorName} mentioned you in a post`,
      body: truncate(data.postTitle, 150),
      postId: data.postId as PostId,
      metadata: { postUrl: data.postUrl, excerpt: data.excerpt, actorName },
    }))
  }

  if (event.type === 'comment.mentioned') {
    const data = event.data
    const actorName =
      config.mentionerName?.trim() ||
      (event.actor.type === 'user' ? event.actor.displayName?.trim() : undefined) ||
      'Anonymous user'
    return principalIds.map((principalId) => ({
      principalId,
      type: 'comment_mentioned' as NotificationType,
      title: `${actorName} mentioned you in a comment`,
      body: truncate(data.postTitle, 150),
      postId: data.postId as PostId,
      commentId: data.commentId as PostCommentId,
      metadata: { postUrl: data.postUrl, excerpt: data.excerpt, actorName },
    }))
  }

  if (isModerationDecisionEventType(event.type)) {
    const { decision, item, commentId } = config
    if (!decision || !item || !postTitle) return []
    // A rejected item is gone, so its row carries no post to open.
    return principalIds.map((principalId) => ({
      principalId,
      type: 'post_moderated' as NotificationType,
      title: moderationDecisionTitle(item, decision),
      body: truncate(postTitle, 150),
      ...(decision === 'approved' ? { postId, commentId } : {}),
      metadata: {
        postTitle,
        boardSlug,
        postUrl,
        moderationDecision: decision,
        moderatedItem: item,
      },
    }))
  }

  if (event.type === 'post.owner_assigned') {
    return principalIds.map((principalId) => ({
      principalId,
      type: 'post_owner_assigned' as NotificationType,
      title: 'You were assigned a post',
      body: postTitle ? `"${postTitle}" was assigned to you` : undefined,
      postId,
      metadata: { postTitle, boardSlug, postUrl },
    }))
  }

  if (event.type === 'post.subscriber_added') {
    const { authorName } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'post_subscriber_added' as NotificationType,
      title: `${authorName} subscribed you to a post`,
      body: postTitle ? truncate(postTitle, 150) : undefined,
      postId,
      metadata: { postTitle, boardSlug, postUrl, actorName: authorName },
    }))
  }

  if (event.type === 'conversation.assigned') {
    const { conversationId, assignedAgentPrincipalId } = config
    return principalIds.map((principalId) => {
      const isDirectAssignee =
        !!assignedAgentPrincipalId && principalId === assignedAgentPrincipalId
      return {
        principalId,
        type: 'conversation_assigned' as NotificationType,
        title: isDirectAssignee
          ? 'You were assigned a conversation'
          : 'A conversation was assigned to your team',
        metadata: { conversationId },
      }
    })
  }

  if (event.type === 'ticket.assigned') {
    const { ticketId, assignedPrincipalId } = config
    return principalIds.map((principalId) => {
      const isDirectAssignee = !!assignedPrincipalId && principalId === assignedPrincipalId
      return {
        principalId,
        type: 'ticket_assigned' as NotificationType,
        title: isDirectAssignee
          ? 'You were assigned a ticket'
          : 'A ticket was assigned to your team',
        metadata: { ticketId },
      }
    })
  }

  if (event.type === 'assistant.handed_off') {
    const { conversationId, reason } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'assistant_handed_off' as NotificationType,
      title: 'The AI agent handed off a conversation',
      // A reason is usually a fixed id; show its label when it has one.
      body: truncate(reason ? (HANDOFF_REASON_LABELS[reason] ?? reason) : '', 150),
      metadata: { conversationId },
    }))
  }

  if (event.type === 'conversation.note_mentioned') {
    const { conversationId, ticketId, authorName, preview } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'chat_mention' as NotificationType,
      title: ticketId
        ? `${authorName} mentioned you on a ticket`
        : `${authorName} mentioned you in a conversation`,
      body: preview,
      metadata: ticketId
        ? { ticketId, actorName: authorName }
        : { conversationId, actorName: authorName },
    }))
  }

  if (event.type === 'ticket.status_changed') {
    const {
      ticketId,
      conversationId,
      title,
      stageLabel,
      previousStageLabel,
      closedGeneric,
      requesterPrincipalId,
      portalPrincipalIds,
    } = config
    const body = previousStageLabel
      ? `Moved from ${previousStageLabel} to ${stageLabel}`
      : 'Open the ticket to see the latest update.'
    return principalIds.map((principalId) => ({
      principalId,
      type: 'ticket_status_changed' as NotificationType,
      title: `${title} is now ${stageLabel}`,
      body,
      // audience routes the deep link: the requester's row opens the pair's
      // conversation thread (converged Messages — carried as conversationId),
      // an agent watcher's row opens the admin inbox. A config with no
      // requesterPrincipalId at all is a pre-watchers outbox row being
      // redrained — omit audience so the client's portal default preserves its
      // requester-only behavior. The title and stage labels let the bell word
      // the row in the reader's language.
      metadata:
        requesterPrincipalId === undefined
          ? {
              ticketId,
              conversationId,
              ticketTitle: title,
              stageLabel,
              previousStageLabel,
              ...(closedGeneric && { closedGeneric }),
            }
          : {
              ticketId,
              conversationId,
              ticketTitle: title,
              stageLabel,
              previousStageLabel,
              ...(closedGeneric && { closedGeneric }),
              audience: customerAudience(principalId, requesterPrincipalId, portalPrincipalIds),
            },
    }))
  }

  if (event.type === 'ticket.replied') {
    const {
      ticketId,
      conversationId,
      title,
      authorName,
      preview,
      requesterPrincipalId,
      portalPrincipalIds,
    } = config
    return principalIds.map((principalId) => {
      const audience = customerAudience(principalId, requesterPrincipalId, portalPrincipalIds)
      // A customer's row (the requester's, or one the ticket was shared with)
      // names the author as their thread does.
      const name = (audience === 'portal' && config.requesterAuthorName) || authorName
      return {
        principalId,
        type: 'ticket_replied' as NotificationType,
        title: `${name} replied on ${title}`,
        body: preview,
        metadata: {
          ticketId,
          conversationId,
          ticketTitle: title,
          actorName: name,
          audience,
        },
      }
    })
  }

  if (event.type === 'ticket.note_added') {
    const { ticketId, title, authorName, preview } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'ticket_note_added' as NotificationType,
      title: `${authorName} added an internal note on ${title}`,
      body: preview,
      // Note recipients are always agents (role-filtered in the target builder).
      metadata: { ticketId, actorName: authorName, audience: 'admin' },
    }))
  }

  if (event.type === 'ticket.external_status_changed') {
    const { ticketId, title, reference, externalStatus, transition } = config
    const issueLabel = reference ? `Linked issue ${reference}` : 'A linked issue'
    const verb =
      transition === 'closed'
        ? 'was closed'
        : transition === 'reopened'
          ? 'was reopened'
          : `moved to "${externalStatus}"`
    return principalIds.map((principalId) => ({
      principalId,
      type: 'ticket_external_status_changed' as NotificationType,
      title: `${issueLabel} ${verb} on ${title}`,
      // Recipients are always agent watchers (role-filtered in the target builder).
      metadata: { ticketId, audience: 'admin' },
    }))
  }

  if (event.type === 'ticket.due_soon' || event.type === 'ticket.overdue') {
    const { ticketId, title, dueAt } = config
    const overdue = event.type === 'ticket.overdue'
    return principalIds.map((principalId) => ({
      principalId,
      type: (overdue ? 'ticket_overdue' : 'ticket_due_soon') as NotificationType,
      // Worded again in the reader's language from `ticketTitle`
      // (notification-text.ts); this English must match that default.
      title: overdue ? `${title} is overdue` : `${title} is due soon`,
      // Recipients are always the assignee or the assigned team's members.
      metadata: { ticketId, ticketTitle: title, dueAt, audience: 'admin' },
    }))
  }

  if (event.type === 'ticket.subscriber_added') {
    const { ticketId, title, authorName } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'ticket_subscriber_added' as NotificationType,
      title: `${authorName} added you as a watcher on ${title}`,
      // Only a teammate is ever added by someone else (getTicketSubscriberAddedTargets).
      metadata: { ticketId, actorName: authorName, audience: 'admin' },
    }))
  }

  if (event.type === 'message.created') {
    const { conversationId, authorName, preview } = config
    return principalIds.map((principalId) => ({
      principalId,
      type: 'chat_message' as NotificationType,
      title: `New message from ${authorName}`,
      body: preview,
      metadata: { conversationId, actorName: authorName },
    }))
  }

  if (isMonitorAlertEvent(event.type) && config.monitorAlert) {
    const alert = config.monitorAlert
    // Stored in English with UTC times; the bell words it again in the
    // reader's language and local time from the alert itself.
    return principalIds.map((principalId) => ({
      principalId,
      type: 'status_monitor_alert' as NotificationType,
      title: truncate(monitorAlertHeadline(alert), 200),
      body: monitorAlertStatusLine(alert, new Date(), utcClock),
      metadata: { monitorAlert: alert, audience: 'admin' },
    }))
  }

  if (event.type === 'status.incident_created' || event.type === 'status.maintenance_scheduled') {
    const c = config as Record<string, unknown>
    const incidentTitle = (c.incidentTitle as string) ?? 'Status update'
    const isMaintenance = event.type === 'status.maintenance_scheduled'
    const title = isMaintenance
      ? `Scheduled maintenance: ${incidentTitle}`
      : `New incident: ${incidentTitle}`
    return principalIds.map((principalId) => ({
      principalId,
      type: 'status_incident' as NotificationType,
      title,
      body: truncate((c.statusLabel as string) ?? '', 150),
      metadata: {
        incidentId: c.incidentId,
        incidentTitle,
        incidentUrl: c.incidentUrl,
        kind: c.kind,
        impact: c.impact,
        statusLabel: c.statusLabel,
      },
    }))
  }

  return []
}

/**
 * Filter built notifications down to the ones each principal's in-app
 * preference matrix allows. A principal with no entry in `prefsMap` keeps
 * every notification (default-on, matches `shouldNotify`'s own default) —
 * this is the no-regression path for every existing user until they touch
 * the preference matrix.
 */
export function filterByInAppPreference(
  notifications: CreateNotificationInput[],
  prefsMap: Map<PrincipalId, NotificationPreferencesData>
): CreateNotificationInput[] {
  return notifications.filter((n) => {
    const prefs = prefsMap.get(n.principalId)
    if (!prefs) return true
    return shouldNotify(prefs, n.type, 'inApp')
  })
}

/**
 * Which surface a ticket bell opens for one recipient: the portal thread for a
 * customer (the requester, or anyone the ticket was shared with), the admin
 * inbox for a teammate.
 */
function customerAudience(
  principalId: string,
  requesterPrincipalId: string | null | undefined,
  portalPrincipalIds: string[] | undefined
): 'portal' | 'admin' {
  if (requesterPrincipalId && principalId === requesterPrincipalId) return 'portal'
  return portalPrincipalIds?.includes(principalId) ? 'portal' : 'admin'
}
