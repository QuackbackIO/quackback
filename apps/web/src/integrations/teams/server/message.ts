/**
 * Teams message building utilities.
 * Creates Adaptive Card formatted messages for the Graph API conversationMessage resource.
 *
 * Graph API requires:
 * - body.contentType = "html" with <attachment id="..."></attachment> references
 * - attachments[].id matching the reference in body
 * - attachments[].content as a JSON string (not an object)
 *
 * See: https://learn.microsoft.com/en-us/graph/api/channel-post-messages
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
  plainTeamsText,
  monitorAlertFields,
  monitorAlertHeadline,
  monitorAlertLine,
  monitorAlertLinks,
} from '@/lib/server/integrations/chat-monitor-alert'
import type { MonitorAlert } from '@/lib/shared/status-monitor-alert'

interface TeamsMessage {
  body: { contentType: 'html'; content: string }
  attachments: Array<{
    id: string
    contentType: 'application/vnd.microsoft.card.adaptive'
    contentUrl: null
    content: string
  }>
}

function textBlock(text: string, opts?: { weight?: string; size?: string; color?: string }) {
  return { type: 'TextBlock', text, wrap: true, ...opts }
}

function buildCard(body: unknown[], actions?: unknown[]): TeamsMessage {
  const cardId = '74d20c7f58e4'
  const card = {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    body,
    ...(actions ? { actions } : {}),
  }

  return {
    body: {
      contentType: 'html',
      content: `<attachment id="${cardId}"></attachment>`,
    },
    attachments: [
      {
        id: cardId,
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: JSON.stringify(card),
      },
    ],
  }
}

/** A status page event as a card linking the public incident page. */
function statusMessage(notice: StatusNotice, links: SectionOrigins): TeamsMessage {
  const state = [notice.state, notice.impact].filter(Boolean).join(' · ')
  return buildCard(
    [
      textBlock(`${statusNoticeEmoji(notice)} ${notice.headline}`, {
        weight: 'Bolder',
        size: 'Small',
      }),
      textBlock(notice.title, { weight: 'Bolder', size: 'Medium' }),
      textBlock(state),
      ...(notice.update ? [textBlock(truncate(notice.update, 500))] : []),
      ...(notice.window ? [textBlock(`Window: ${notice.window}`, { size: 'Small' })] : []),
      ...(notice.services.length > 0
        ? [
            textBlock(`Affected: ${notice.services.join(', ')}`, {
              size: 'Small',
              color: 'Accent',
            }),
          ]
        : []),
    ],
    [
      {
        type: 'Action.OpenUrl',
        title: 'View status page',
        url: sectionUrl('status', notice.path, links),
      },
    ]
  )
}

/**
 * Build a Teams Adaptive Card message for an event, or null when it posts
 * nothing (a status event without a notice: see loadStatusNotice).
 */
/**
 * A monitor alert for the team, as a card whose actions open the incident
 * page and act on nothing.
 */
export function buildTeamsMonitorAlert(
  alert: MonitorAlert,
  rootUrl: string,
  now: Date = new Date()
): TeamsMessage {
  const fields = monitorAlertFields(alert)
  return buildCard(
    [
      textBlock(`${monitorAlertEmoji(alert)} ${monitorAlertHeadline(alert)}`, {
        weight: 'Bolder',
        size: 'Medium',
      }),
      textBlock(monitorAlertLine(alert, now)),
      ...(fields.length > 0
        ? [
            {
              type: 'FactSet',
              facts: fields.map((f) => ({
                title: f.label,
                value: truncate(f.label === 'Root cause' ? plainTeamsText(f.value) : f.value, 300),
              })),
            },
          ]
        : []),
    ],
    monitorAlertLinks(alert, rootUrl).map((link) => ({
      type: 'Action.OpenUrl',
      title: link.label,
      url: link.url,
    }))
  )
}

export function buildTeamsMessage(
  event: EventData,
  links: SectionOrigins,
  status?: StatusNotice | null,
  /** A monitor event's alert (see monitorAlertFor); without one it posts nothing. */
  alert?: MonitorAlert | null
): TeamsMessage | null {
  if (isStatusNoticeEvent(event.type)) return status ? statusMessage(status, links) : null
  if (isMonitorAlertEvent(event.type))
    return alert ? buildTeamsMonitorAlert(alert, links.primary) : null

  switch (event.type) {
    case 'post.created': {
      const { post } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const content = truncate(stripHtml(post.content), 300)
      const author = getAuthorName(post)

      return buildCard(
        [
          textBlock(`📬 New feedback from ${author}`, { weight: 'Bolder', size: 'Small' }),
          textBlock(post.title, { weight: 'Bolder', size: 'Medium' }),
          ...(content ? [textBlock(content)] : []),
          textBlock(`Board: ${post.boardSlug}`, { size: 'Small', color: 'Accent' }),
        ],
        [{ type: 'Action.OpenUrl', title: 'View in Portal', url: postUrl }]
      )
    }

    case 'post.status_changed': {
      const { post, previousStatus, newStatus } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const emoji = getStatusEmoji(newStatus)
      const actor = event.actor.email || 'System'

      return buildCard(
        [
          textBlock(`${emoji} Status changed by ${actor}`, { weight: 'Bolder', size: 'Small' }),
          textBlock(post.title, { weight: 'Bolder', size: 'Medium' }),
          textBlock(`${formatStatus(previousStatus)} → **${formatStatus(newStatus)}**`),
        ],
        [{ type: 'Action.OpenUrl', title: 'View in Portal', url: postUrl }]
      )
    }

    case 'post.updated': {
      const { post, changedFields } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const actor = event.actor.email || 'System'
      const fields = changedFields.join(', ')

      return buildCard(
        [
          textBlock(`✏️ Post updated by ${actor}`, { weight: 'Bolder', size: 'Small' }),
          textBlock(post.title, { weight: 'Bolder', size: 'Medium' }),
          textBlock(`Changed: ${fields}`),
        ],
        [{ type: 'Action.OpenUrl', title: 'View in Portal', url: postUrl }]
      )
    }

    case 'post.deleted': {
      const { post } = event.data
      const actor = event.actor.email || 'System'

      return buildCard([
        textBlock(`🗑️ Post deleted by ${actor}`, { weight: 'Bolder', size: 'Small' }),
        textBlock(post.title, { weight: 'Bolder', size: 'Medium' }),
      ])
    }

    case 'post.merged': {
      const { duplicatePost, canonicalPost } = event.data
      const canonicalUrl = buildPostUrl(links, canonicalPost.boardSlug, canonicalPost.id)
      const actor = event.actor.email || 'System'

      return buildCard(
        [
          textBlock(`🔀 Post merged by ${actor}`, { weight: 'Bolder', size: 'Small' }),
          textBlock(`"${duplicatePost.title}" → "${canonicalPost.title}"`, {
            weight: 'Bolder',
            size: 'Medium',
          }),
        ],
        [{ type: 'Action.OpenUrl', title: 'View Canonical Post', url: canonicalUrl }]
      )
    }

    case 'comment.created': {
      const { comment, post } = event.data
      const postUrl = buildPostUrl(links, post.boardSlug, post.id)
      const content = truncate(commentPlainText(comment), 300)
      const author = getAuthorName(comment)

      return buildCard(
        [
          textBlock(`💬 New comment from ${author}`, { weight: 'Bolder', size: 'Small' }),
          textBlock(post.title, { weight: 'Bolder', size: 'Medium' }),
          ...(content ? [textBlock(content)] : []),
        ],
        [{ type: 'Action.OpenUrl', title: 'View in Portal', url: postUrl }]
      )
    }

    default:
      return buildCard([textBlock(`Event: ${(event as { type: string }).type}`)])
  }
}
