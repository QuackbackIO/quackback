/**
 * The incident page's linked support conversations: those the viewer may
 * open in full, the rest counted, and when the first was linked and the
 * replies went out (the report's timeline lines).
 */
import type { ConversationId, StatusIncidentConversationId } from '@quackback/ids'
import {
  conversations,
  db,
  desc,
  eq,
  principal,
  statusIncidentConversations,
  type StatusLinkReplyState,
} from '@/lib/server/db'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import {
  canonicalTarget,
  linksOf,
  nameOf,
  summarizeTarget,
  type LinkTarget,
  type LinkTargetSummary,
} from './status.conversation-links'

/** One linked conversation on the incident page. */
export interface IncidentLinkedConversation {
  linkId: StatusIncidentConversationId
  conversationId: ConversationId
  /** The customer's name, when the conversation has one. */
  contactName: string | null
  subject: string | null
  preview: string | null
  conversationStatus: 'open' | 'snoozed' | 'closed'
  linkedAt: string
  linkedByName: string | null
  replyState: StatusLinkReplyState
  repliedAt: string | null
  replyError: string | null
}

export interface IncidentLinks {
  target: LinkTargetSummary
  /** The conversations the viewer can open, newest link first. */
  conversations: IncidentLinkedConversation[]
  /** Linked conversations the viewer cannot open. */
  hiddenCount: number
  firstLinkedAt: string | null
  /** Replies sent so far, and when the first went out. */
  repliedCount: number
  firstRepliedAt: string | null
}

/**
 * The conversations linked to an incident, those the viewer may open
 * (`visible`) in full and the rest only counted.
 */
export async function listIncidentLinks(
  target: LinkTarget,
  visible: (ids: ConversationId[]) => Promise<Set<ConversationId>>
): Promise<IncidentLinks | null> {
  const canonical = await canonicalTarget(target)
  if (!canonical) return null
  const summary = await summarizeTarget(canonical)
  if (!summary) return null
  const rows = await db
    .select({
      linkId: statusIncidentConversations.id,
      conversationId: statusIncidentConversations.conversationId,
      linkedAt: statusIncidentConversations.createdAt,
      linkedBy: statusIncidentConversations.linkedBy,
      replyState: statusIncidentConversations.replyState,
      repliedAt: statusIncidentConversations.repliedAt,
      replyError: statusIncidentConversations.replyError,
      subject: conversations.subject,
      preview: conversations.lastMessagePreview,
      status: conversations.status,
      contactName: principal.displayName,
    })
    .from(statusIncidentConversations)
    .innerJoin(conversations, eq(conversations.id, statusIncidentConversations.conversationId))
    .leftJoin(principal, eq(principal.id, conversations.visitorPrincipalId))
    .where(linksOf(canonical))
    .orderBy(desc(statusIncidentConversations.createdAt))
  const canOpen = await visible(rows.map((r) => r.conversationId))
  const names = new Map<string, string | null>()
  for (const by of new Set(rows.map((r) => r.linkedBy).filter((p) => p !== null))) {
    names.set(by, await nameOf(by))
  }
  const replied = rows.filter((r) => r.repliedAt !== null)
  const earliest = (dates: Date[]) =>
    dates.length > 0 ? toIsoString(new Date(Math.min(...dates.map((d) => d.getTime())))) : null
  return {
    target: summary,
    conversations: rows
      .filter((r) => canOpen.has(r.conversationId))
      .map((r) => ({
        linkId: r.linkId,
        conversationId: r.conversationId,
        contactName: r.contactName,
        subject: r.subject,
        preview: r.preview,
        conversationStatus: r.status,
        linkedAt: toIsoString(r.linkedAt),
        linkedByName: r.linkedBy ? (names.get(r.linkedBy) ?? null) : null,
        replyState: r.replyState,
        repliedAt: toIsoStringOrNull(r.repliedAt),
        replyError: r.replyError,
      })),
    hiddenCount: rows.filter((r) => !canOpen.has(r.conversationId)).length,
    firstLinkedAt: earliest(rows.map((r) => r.linkedAt)),
    repliedCount: replied.length,
    firstRepliedAt: earliest(replied.map((r) => r.repliedAt!)),
  }
}
