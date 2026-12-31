/**
 * Slack message building utilities.
 * Creates Block Kit formatted messages for different event types.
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
} from '@/lib/server/integrations/chat-status-notice'
import {
  isMonitorAlertEvent,
  monitorAlertEmoji,
  monitorAlertFields,
  monitorAlertHeadline,
  monitorAlertLine,
  monitorAlertLinks,
} from '@/lib/server/integrations/chat-monitor-alert'
import type { MonitorAlert } from '@/lib/shared/status-monitor-alert'

interface SlackMessage {
  text: string
  blocks?: unknown[]
}

const MRKDWN_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
}

/**
 * Escape special characters for Slack mrkdwn format.
 */
export function escapeSlackMrkdwn(text: string): string {
  return text.replace(/[&<>]/g, (char) => MRKDWN_ESCAPE_MAP[char] ?? char)
}

/**
 * Format text as a Slack quote block by prefixing each line with '>'.
 */
function quoteText(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

/** A status page event: what happened, the incident, its latest words, and where. */
function statusMessage(notice: StatusNotice, links: SectionOrigins): SlackMessage {
  const url = sectionUrl('status', notice.path, links)
  const state = [notice.state, notice.impact].filter(Boolean).join(' · ')
  const lines = [`> *<${url}|${escapeSlackMrkdwn(notice.title)}>*`, `> ${escapeSlackMrkdwn(state)}`]
  if (notice.update) lines.push(quoteText(escapeSlackMrkdwn(truncate(notice.update, 500))))
  const context = [
    notice.window ? `Window: ${notice.window}` : null,
    notice.services.length > 0 ? `Affected: ${notice.services.join(', ')}` : null,
  ].filter((line): line is string => line !== null)

  return {
    text: `${notice.headline}: ${notice.title}`,
    blocks: [
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: `${statusNoticeEmoji(notice)} *${notice.headline}*` }],
      },
      { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } },
      ...(context.length > 0
        ? [
            {
              type: 'context',
              elements: [{ type: 'mrkdwn', text: escapeSlackMrkdwn(context.join('  ·  ')) }],
            },
          ]
        : []),
    ],
  }
}

/** A time Slack shows in each reader's own time zone, with UTC as the fallback. */
function slackClock(iso: string): string {
  const seconds = Math.floor(Date.parse(iso) / 1000)
  return `<!date^${seconds}^{time}|${new Date(iso).toISOString().slice(11, 16)} UTC>`
}

/**
 * Text with its times shown in each reader's time zone: `write` words it with
 * a clock, everything else is escaped.
 */
function withSlackClock(write: (clock: (iso: string) => string) => string): string {
  const times: string[] = []
  const text = write((iso) => `\uE000${times.push(iso) - 1}\uE000`)
  return escapeSlackMrkdwn(text).replace(/\uE000(\d+)\uE000/g, (_, i: string) =>
    slackClock(times[Number(i)]!)
  )
}

/**
 * A monitor alert for the team: the headline, where the incident stands, the
 * facts of a Down alert and its links. Its links open the incident page and
 * act on nothing.
 */
export function buildSlackMonitorAlert(
  alert: MonitorAlert,
  rootUrl: string,
  now: Date = new Date()
): SlackMessage {
  const headline = monitorAlertHeadline(alert)
  const fields = monitorAlertFields(alert, (iso) => iso).map((f) => ({
    label: f.label,
    value:
      f.label === 'Down since' ? slackClock(f.value) : escapeSlackMrkdwn(truncate(f.value, 300)),
  }))
  const links = monitorAlertLinks(alert, rootUrl)
  return {
    text: `${headline}. ${monitorAlertLine(alert, now)}`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${monitorAlertEmoji(alert)} *${escapeSlackMrkdwn(headline)}*\n${withSlackClock((clock) => monitorAlertLine(alert, now, clock))}`,
        },
      },
      ...(fields.length > 0
        ? [
            {
              type: 'section',
              fields: fields.map((f) => ({
                type: 'mrkdwn',
                text: `*${escapeSlackMrkdwn(f.label)}*\n${f.value}`,
              })),
            },
          ]
        : []),
      {
        type: 'actions',
        elements: links.map((link) => ({
          type: 'button',
          text: { type: 'plain_text', text: link.label },
          url: link.url,
          ...(link.primary ? { style: 'primary' } : {}),
        })),
      },
    ],
  }
}

/**
 * Build a Slack message for an event.
 * Returns null when the event should not produce a Slack message
 * (e.g. agent-sent support messages — notifying on your own replies is noise).
 * @param event - The event data
 * @param links - Where each portal section is linked
 * @param status - A status event's notice (see loadStatusNotice); without one
 *   a status event posts nothing
 */
export function buildSlackMessage(
  event: EventData,
  links: SectionOrigins,
  status?: StatusNotice | null,
  /** A monitor event's alert (see monitorAlertFor); without one it posts nothing. */
  alert?: MonitorAlert | null
): SlackMessage | null {
  if (isStatusNoticeEvent(event.type)) return status ? statusMessage(status, links) : null
  if (isMonitorAlertEvent(event.type))
    return alert ? buildSlackMonitorAlert(alert, links.primary) : null

  switch (event.type) {
    case 'post.created': {
      const { post } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const content = truncate(stripHtml(post.content), 300)
      const author = getAuthorName(post)

      return {
        text: `New feedback from ${author}: ${post.title}`,
        blocks: [
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `📬 New feedback from *${escapeSlackMrkdwn(author)}*` },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${postUrl}|${escapeSlackMrkdwn(post.title)}>*\n${quoteText(escapeSlackMrkdwn(content))}`,
            },
          },
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `in <${sectionUrl('feedback', '/', links)}?board=${post.boardSlug}|${escapeSlackMrkdwn(post.boardSlug)}>`,
              },
            ],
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
        text: `Status changed on "${post.title}": ${formatStatus(previousStatus)} → ${formatStatus(newStatus)}`,
        blocks: [
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `${emoji} Status changed by *${escapeSlackMrkdwn(actor)}*` },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${postUrl}|${escapeSlackMrkdwn(post.title)}>*\n> ${formatStatus(previousStatus)} → *${formatStatus(newStatus)}*`,
            },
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
        text: `Post updated by ${actor}: ${post.title}`,
        blocks: [
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `✏️ Post updated by *${escapeSlackMrkdwn(actor)}*` },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${postUrl}|${escapeSlackMrkdwn(post.title)}>*\n> Changed: ${escapeSlackMrkdwn(fields)}`,
            },
          },
        ],
      }
    }

    case 'post.deleted': {
      const { post } = event.data
      const actor = event.actor.email || 'System'

      return {
        text: `Post deleted by ${actor}: ${post.title}`,
        blocks: [
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `🗑️ Post deleted by *${escapeSlackMrkdwn(actor)}*` },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *${escapeSlackMrkdwn(post.title)}*`,
            },
          },
        ],
      }
    }

    case 'post.merged': {
      const { duplicatePost, canonicalPost } = event.data
      const canonicalUrl = buildPostUrl(links, canonicalPost.boardSlug, canonicalPost.id)
      const actor = event.actor.email || 'System'

      return {
        text: `Post merged by ${actor}: "${duplicatePost.title}" → "${canonicalPost.title}"`,
        blocks: [
          {
            type: 'context',
            elements: [{ type: 'mrkdwn', text: `🔀 Post merged by *${escapeSlackMrkdwn(actor)}*` }],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *${escapeSlackMrkdwn(duplicatePost.title)}* → *<${canonicalUrl}|${escapeSlackMrkdwn(canonicalPost.title)}>*`,
            },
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
        text: `New comment from ${author} on "${post.title}"`,
        blocks: [
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `💬 New comment from *${escapeSlackMrkdwn(author)}*` },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${postUrl}|${escapeSlackMrkdwn(post.title)}>*\n${quoteText(escapeSlackMrkdwn(content))}`,
            },
          },
        ],
      }
    }

    case 'changelog.published': {
      const { changelog } = event.data
      const changelogUrl = sectionUrl('changelog', '/changelog', links)
      const content = truncate(stripHtml(changelog.contentPreview || ''), 300)
      const actor = event.actor.displayName || event.actor.email || 'System'

      return {
        text: `Changelog published: ${changelog.title}`,
        blocks: [
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `📢 Changelog published by *${escapeSlackMrkdwn(actor)}*`,
              },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${changelogUrl}|${escapeSlackMrkdwn(changelog.title)}>*\n${quoteText(escapeSlackMrkdwn(content))}`,
            },
          },
        ],
      }
    }

    case 'conversation.created': {
      const { conversation } = event.data
      const inboxUrl = `${links.primary}/admin/inbox?c=${conversation.id}`
      const visitor = conversation.visitorEmail || 'Anonymous visitor'
      const subject = conversation.subject?.trim() || 'New conversation'
      const opening = truncate(stripHtml(conversation.openingMessage ?? ''), 300)

      return {
        text: `New support conversation from ${visitor}`,
        blocks: [
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `🛟 New support conversation from *${escapeSlackMrkdwn(visitor)}* via ${conversation.channel}`,
              },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: opening
                ? `> *<${inboxUrl}|${escapeSlackMrkdwn(subject)}>*\n${quoteText(escapeSlackMrkdwn(opening))}`
                : `> *<${inboxUrl}|${escapeSlackMrkdwn(subject)}>*`,
            },
          },
        ],
      }
    }

    case 'message.created': {
      const { message, conversation } = event.data
      // Agent replies would notify the team about its own messages — skip them.
      if (message.senderType !== 'visitor') return null

      const inboxUrl = `${links.primary}/admin/inbox?c=${conversation.id}`
      const author = message.authorName || message.authorEmail || 'Visitor'
      const content = truncate(stripHtml(message.content), 300)

      return {
        text: `New support message from ${author}`,
        blocks: [
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `💬 New support message from *${escapeSlackMrkdwn(author)}*`,
              },
            ],
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `> *<${inboxUrl}|Open in inbox>*\n${quoteText(escapeSlackMrkdwn(content))}`,
            },
          },
        ],
      }
    }

    default:
      return { text: `Event: ${(event as { type: string }).type}` }
  }
}
