/**
 * ntfy push notification payload formatting.
 */
import type { EventData } from '@/lib/server/events/types'
import { stripHtml, truncate, formatStatus } from '@/lib/server/events/hook-utils'
import { commentPlainText } from '@/lib/server/markdown-tiptap'
import { buildPostUrl } from '@/lib/server/integrations/message-utils'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'
import {
  isStatusNoticeEvent,
  statusNoticeTag,
  type StatusNotice,
} from '@/lib/server/integrations/chat-status-notice'

export interface NtfyPayload {
  topic: string
  title: string
  message: string
  click?: string
  tags?: string[]
}

/** A status page event as a push that opens the public incident page. */
function statusPayload(notice: StatusNotice, topic: string, links: SectionOrigins): NtfyPayload {
  const lines = [
    [notice.state, notice.impact].filter(Boolean).join(' · '),
    notice.update ? truncate(notice.update, 500) : null,
    notice.window ? `Window: ${notice.window}` : null,
    notice.services.length > 0 ? `Affected: ${notice.services.join(', ')}` : null,
  ].filter((line): line is string => !!line)
  return {
    topic,
    title: `${notice.headline}: ${notice.title}`,
    message: lines.join('\n'),
    click: sectionUrl('status', notice.path, links),
    tags: [statusNoticeTag(notice)],
  }
}

/**
 * The push for an event, or null when it sends none. A status event sends one
 * only with its notice (see loadStatusNotice).
 */
export function buildNtfyPayload(
  event: EventData,
  topic: string,
  links: SectionOrigins,
  status?: StatusNotice | null
): NtfyPayload | null {
  if (isStatusNoticeEvent(event.type)) return status ? statusPayload(status, topic, links) : null

  switch (event.type) {
    case 'post.created': {
      const { post } = event.data
      const body = truncate(stripHtml(post.content ?? ''), 500)
      return {
        topic,
        title: `New feedback: ${post.title}`,
        message: body || post.title,
        click: buildPostUrl(links, post.boardSlug, post.id),
        tags: ['speech_balloon'],
      }
    }

    case 'post.status_changed': {
      const { post, previousStatus, newStatus } = event.data
      return {
        topic,
        title: `Status changed: ${post.title}`,
        message: `${formatStatus(previousStatus)} → ${formatStatus(newStatus)}`,
        click: buildPostUrl(links, post.boardSlug, post.id),
        tags: ['arrows_counterclockwise'],
      }
    }

    case 'comment.created': {
      const { comment, post } = event.data
      const body = truncate(commentPlainText(comment), 500)
      return {
        topic,
        title: `New comment: ${post.title}`,
        message: body || `New comment on "${post.title}"`,
        click: buildPostUrl(links, post.boardSlug, post.id),
        tags: ['speech_balloon'],
      }
    }

    default:
      return null
  }
}
