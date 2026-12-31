/**
 * Discord message building utilities.
 * Creates embed-formatted messages for different event types.
 */

import type { EventData } from '@/lib/server/events/types'
import { stripHtml, truncate, formatStatus, getStatusEmoji } from '@/lib/server/events/hook-utils'
import { commentPlainText } from '@/lib/server/markdown-tiptap'
import { getAuthorName, buildPostUrl } from '@/lib/server/integrations/message-utils'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'
import {
  isStatusNoticeEvent,
  statusNoticeEmoji,
  type StatusNotice,
  type StatusNoticeTone,
} from '@/lib/server/integrations/chat-status-notice'
import {
  escapeDiscordMarkdown,
  isMonitorAlertEvent,
  monitorAlertEmoji,
  monitorAlertFields,
  monitorAlertHeadline,
  monitorAlertLine,
  monitorAlertLinks,
} from '@/lib/server/integrations/chat-monitor-alert'
import type { MonitorAlert, MonitorAlertKind } from '@/lib/shared/status-monitor-alert'

interface DiscordEmbed {
  title?: string
  description?: string
  url?: string
  color?: number
  author?: { name: string }
  fields?: Array<{ name: string; value: string; inline?: boolean }>
  footer?: { text: string }
  timestamp?: string
}

interface DiscordMessage {
  content?: string
  embeds?: DiscordEmbed[]
  /** Link buttons; an empty list removes them on an edit. */
  components?: unknown[]
}

/** Discord embed colors */
const COLORS = {
  blue: 0x5865f2,
  green: 0x57f287,
  yellow: 0xfee75c,
  orange: 0xf0b232,
  grey: 0x99aab5,
  red: 0xed4245,
} as const

const STATUS_TONE_COLORS: Record<StatusNoticeTone, number> = {
  incident: COLORS.red,
  update: COLORS.orange,
  resolved: COLORS.green,
  maintenance: COLORS.blue,
  service: COLORS.yellow,
}

/** A status page event as one embed linking the public incident page. */
function statusMessage(notice: StatusNotice, links: SectionOrigins): DiscordMessage {
  const fields = [
    { name: 'Status', value: truncate(notice.state, 1024), inline: true },
    ...(notice.impact ? [{ name: 'Impact', value: notice.impact, inline: true }] : []),
    ...(notice.window ? [{ name: 'Window', value: notice.window, inline: false }] : []),
    ...(notice.services.length > 0
      ? [{ name: 'Affected', value: truncate(notice.services.join(', '), 1024), inline: false }]
      : []),
  ]
  return {
    embeds: [
      {
        title: truncate(notice.title, 256),
        url: sectionUrl('status', notice.path, links),
        description: notice.update ? truncate(notice.update, 1000) : undefined,
        color: STATUS_TONE_COLORS[notice.tone],
        author: { name: `${statusNoticeEmoji(notice)} ${notice.headline}` },
        fields,
      },
    ],
  }
}

const ALERT_COLORS: Record<MonitorAlertKind, number> = {
  down: COLORS.red,
  up: COLORS.green,
  posted: COLORS.orange,
  auto_posted: COLORS.orange,
  post_blocked: COLORS.yellow,
  flap_damped: COLORS.grey,
  cert_expiring: COLORS.yellow,
}

/**
 * A monitor alert for the team, as one embed with link buttons. The buttons
 * open the incident page and act on nothing.
 */
export function buildDiscordMonitorAlert(
  alert: MonitorAlert,
  rootUrl: string,
  now: Date = new Date()
): DiscordMessage {
  const links = monitorAlertLinks(alert, rootUrl)
  return {
    embeds: [
      {
        title: truncate(`${monitorAlertEmoji(alert)} ${monitorAlertHeadline(alert)}`, 256),
        url: links[links.length - 1]!.url,
        description: truncate(monitorAlertLine(alert, now), 1000),
        color: ALERT_COLORS[alert.kind],
        fields: monitorAlertFields(alert).map((f) => ({
          name: f.label,
          value: truncate(
            f.label === 'Root cause' ? escapeDiscordMarkdown(f.value) : f.value,
            1024
          ),
          inline: f.label !== 'If posted',
        })),
      },
    ],
    components: [
      {
        type: 1,
        components: links.map((link) => ({
          type: 2,
          style: 5,
          label: link.label,
          url: link.url,
        })),
      },
    ],
  }
}

function getStatusColor(status: string): number {
  const map: Record<string, number> = {
    open: COLORS.blue,
    under_review: COLORS.yellow,
    planned: COLORS.orange,
    in_progress: COLORS.yellow,
    complete: COLORS.green,
    closed: COLORS.grey,
  }
  return map[status.toLowerCase().replace(/\s+/g, '_')] ?? COLORS.blue
}

function inboxUrl(links: SectionOrigins, conversationId: string): string {
  return `${links.primary}/admin/inbox?c=${conversationId}`
}

/**
 * Build a Discord message for an event, or null when the event should post
 * nothing (a teammate's own reply in a support conversation).
 *
 * Customer-written text only ever goes in embeds, where Discord never resolves
 * mentions, so a customer typing @everyone cannot ping the server.
 */
export function buildDiscordMessage(
  event: EventData,
  links: SectionOrigins,
  /** A status event's notice (see loadStatusNotice); without one it posts nothing. */
  status?: StatusNotice | null,
  /** A monitor event's alert (see monitorAlertFor); without one it posts nothing. */
  alert?: MonitorAlert | null
): DiscordMessage | null {
  if (isStatusNoticeEvent(event.type)) return status ? statusMessage(status, links) : null
  if (isMonitorAlertEvent(event.type))
    return alert ? buildDiscordMonitorAlert(alert, links.primary) : null

  switch (event.type) {
    case 'post.created': {
      const { post } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const content = truncate(stripHtml(post.content), 300)
      const author = getAuthorName(post)

      return {
        embeds: [
          {
            title: truncate(post.title, 256),
            url: postUrl,
            description: content || undefined,
            color: COLORS.blue,
            author: { name: `📬 New feedback from ${author}` },
            footer: { text: `Board: ${post.boardSlug}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'post.status_changed': {
      const { post, previousStatus, newStatus } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const emoji = getStatusEmoji(newStatus)
      const actor = event.actor.email || 'System'

      return {
        embeds: [
          {
            title: truncate(post.title, 256),
            url: postUrl,
            description: `${formatStatus(previousStatus)} → **${formatStatus(newStatus)}**`,
            color: getStatusColor(newStatus),
            author: { name: `${emoji} Status changed by ${actor}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'post.updated': {
      const { post, changedFields } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const actor = event.actor.email || 'System'
      const fields = changedFields.join(', ')

      return {
        embeds: [
          {
            title: truncate(post.title, 256),
            url: postUrl,
            description: `Changed: ${fields}`,
            color: COLORS.yellow,
            author: { name: `✏️ Post updated by ${actor}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'post.deleted': {
      const { post } = event.data
      const actor = event.actor.email || 'System'

      return {
        embeds: [
          {
            title: truncate(post.title, 256),
            color: COLORS.grey,
            author: { name: `🗑️ Post deleted by ${actor}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'post.merged': {
      const { duplicatePost, canonicalPost } = event.data
      const canonicalUrl = buildPostUrl(links, canonicalPost.boardSlug, canonicalPost.id)
      const actor = event.actor.email || 'System'

      return {
        embeds: [
          {
            title: truncate(canonicalPost.title, 256),
            url: canonicalUrl,
            description: `"${duplicatePost.title}" merged into this post`,
            color: COLORS.orange,
            author: { name: `🔀 Post merged by ${actor}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'comment.created': {
      const { comment, post } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const content = truncate(commentPlainText(comment), 300)
      const author = getAuthorName(comment)

      return {
        embeds: [
          {
            title: truncate(post.title, 256),
            url: postUrl,
            description: content || undefined,
            color: COLORS.blue,
            author: { name: `💬 New comment from ${author}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'conversation.created': {
      const { conversation } = event.data
      const visitor = conversation.visitorEmail || 'Anonymous visitor'

      return {
        embeds: [
          {
            title: truncate(conversation.subject?.trim() || 'New conversation', 256),
            url: inboxUrl(links, conversation.id),
            description: truncate(stripHtml(conversation.openingMessage ?? ''), 300) || undefined,
            color: COLORS.blue,
            author: { name: truncate(`🛟 New support conversation from ${visitor}`, 256) },
            footer: { text: `Channel: ${conversation.channel}` },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    case 'message.created': {
      const { message, conversation } = event.data
      // A teammate's reply would notify the team about its own message.
      if (message.senderType !== 'visitor') return null
      const author = message.authorName || message.authorEmail || 'Visitor'

      return {
        embeds: [
          {
            title: 'Open in inbox',
            url: inboxUrl(links, conversation.id),
            description: truncate(stripHtml(message.content), 300) || undefined,
            color: COLORS.blue,
            author: { name: truncate(`💬 New support message from ${author}`, 256) },
            timestamp: event.timestamp,
          },
        ],
      }
    }

    default:
      return { content: `Quackback event: ${(event as EventData).type}` }
  }
}
