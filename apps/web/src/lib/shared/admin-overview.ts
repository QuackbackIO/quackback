/**
 * Admin Overview — types and mapping helpers.
 *
 * Labels and hrefs are derived from real columns:
 *   conversations.waitingSince, conversations.priority, post_statuses.{name,slug,category,isDefault},
 *   changelog_entries.publishedAt, kb_articles.publishedAt.
 * Do not invent status names such as "Unreviewed" or "Ready to announce".
 *
 * Labels match the admin modules (Support, Feedback, Changelog, Help Center, Status).
 * The page is workspace-wide. Personal relevance is expressed by ordering
 * (`mine` first within a kind) and the owner avatar, not by a scope filter.
 */
import type { ConversationPriority } from '@/lib/shared/conversation/types'
import { getInitials } from '@/lib/shared/utils'

export type AdminEntity = 'conversation' | 'post' | 'changelog' | 'article'

export type OverviewAttentionKind = 'support' | 'feedback'

export type OverviewReasonTone = 'urgent' | 'neutral' | 'info' | 'success'

export type OverviewAttentionItem = {
  id: string
  kind: OverviewAttentionKind
  entity: AdminEntity
  /** Null for a conversation with no subject and no message text yet. */
  title: string | null
  link: OverviewLink
  /** Why the row is here: the page words it in the teammate's language. */
  reason: OverviewReason
  reasonTone: OverviewReasonTone
  /** Status or priority hex, when the reason maps to a real colored field. */
  reasonColor?: string | null
  /**
   * At most two facts the page words: a conversation's visitor and how long
   * it has waited, or a post's board and age ("Feature Requests · 9d").
   */
  meta: OverviewAttentionMeta
  ownerName: string | null
  ownerInitials: string | null
  /** Assigned to or owned by the viewer. */
  mine: boolean
}

/**
 * Why a row needs attention: a conversation's real priority, no assignee, or
 * a wait for a reply; or the name of a post's status as the workspace wrote it.
 */
export type OverviewReason =
  | { kind: 'priority'; priority: 'urgent' | 'high' }
  | { kind: 'unassigned' }
  | { kind: 'waiting' }
  | { kind: 'status'; name: string }

/**
 * A row's facts: the visitor's name (null when the visitor gave none) and
 * when they began waiting, or a post's board name and when it was posted or
 * shipped.
 */
export type OverviewAttentionMeta =
  | { kind: 'support'; visitorName: string | null; waitingSince: string | null }
  | { kind: 'feedback'; boardName: string; at: string }

export type OverviewLink = {
  to: string
  search?: Record<string, string | string[] | undefined>
  params?: Record<string, string>
}

export type OverviewMetric = {
  key: 'waiting' | 'feedback' | 'complete' | 'helpCenter' | 'subscribers' | 'incidents'
  /** The items, e.g. "feedback posts". */
  label: string
  /** The state of those items, e.g. "with no changelog". */
  detail: string
  count: number
  link: OverviewLink
  filter: OverviewAttentionKind | 'helpCenter' | 'status'
}

type OverviewMetricsInput = {
  support?: { waitingCount: number; waitingLink: OverviewLink }
  feedback?: {
    reviewCount: number
    completeCount: number
    reviewLink: OverviewLink | null
    completeLink: OverviewLink | null
  }
  help?: { draftCount: number; draftLink: OverviewLink }
  status?: {
    /** Null where the viewer cannot see the subscriber list. */
    subscriberCount: number | null
    openIncidentCount: number
    subscribersLink: OverviewLink
    incidentsLink: OverviewLink
  }
  /** Changelog is on: shipped ideas can wait for an announcement. */
  changelog?: boolean
}

/** Count on the left, item + state on the right. No units or invented status names. */
export function buildOverviewMetrics(input: OverviewMetricsInput): OverviewMetric[] {
  const metrics: OverviewMetric[] = []
  if (input.support) {
    const n = input.support.waitingCount
    metrics.push({
      key: 'waiting',
      label: n === 1 ? 'conversation' : 'conversations',
      detail: 'waiting for reply',
      count: n,
      link: input.support.waitingLink,
      filter: 'support',
    })
  }
  if (input.feedback?.reviewLink) {
    const n = input.feedback.reviewCount
    metrics.push({
      key: 'feedback',
      label: n === 1 ? 'post' : 'posts',
      detail: 'to review',
      count: n,
      link: input.feedback.reviewLink,
      filter: 'feedback',
    })
  }
  if (input.changelog && input.feedback?.completeLink) {
    const n = input.feedback.completeCount
    metrics.push({
      key: 'complete',
      label: n === 1 ? 'post' : 'posts',
      detail: 'shipped, not announced',
      count: n,
      link: input.feedback.completeLink,
      filter: 'feedback',
    })
  }
  if (input.help) {
    const n = input.help.draftCount
    metrics.push({
      key: 'helpCenter',
      label: n === 1 ? 'help center article' : 'help center articles',
      detail: 'in draft',
      count: n,
      link: input.help.draftLink,
      filter: 'helpCenter',
    })
  }
  if (input.status) {
    const subscribers = input.status.subscriberCount
    const incidents = input.status.openIncidentCount
    if (subscribers !== null) {
      metrics.push({
        key: 'subscribers',
        label: subscribers === 1 ? 'subscriber' : 'subscribers',
        detail: 'to your status page',
        count: subscribers,
        link: input.status.subscribersLink,
        filter: 'status',
      })
    }
    metrics.push({
      key: 'incidents',
      label: incidents === 1 ? 'incident' : 'incidents',
      detail: 'still open',
      count: incidents,
      link: input.status.incidentsLink,
      filter: 'status',
    })
  }
  return metrics
}

/**
 * The counts card's columns: never 3-up on a phone, where 3 skinny columns
 * overflow the metric labels, and every row full, since an empty cell shows
 * as a grey block. With five, the last count takes the rest of its row.
 */
export function overviewMetricGridClass(count: number): string {
  if (count <= 1) return 'grid-cols-1'
  if (count === 2) return 'grid-cols-2'
  if (count === 3) return 'grid-cols-1 sm:grid-cols-3'
  if (count === 4) return 'grid-cols-2 lg:grid-cols-4'
  if (count === 5) return 'grid-cols-2 sm:grid-cols-3 [&>*:last-child]:col-span-2'
  return 'grid-cols-2 sm:grid-cols-3'
}

export type OverviewMomentumItem = {
  postId: string
  entity: 'post'
  title: string
  votesLast7d: number
  link: OverviewLink
}

export type OverviewPublishStatus = 'draft' | 'scheduled'

export type OverviewPublishItem = {
  id: string
  product: 'changelog' | 'helpCenter'
  entity: 'changelog' | 'article'
  title: string
  link: OverviewLink
  status: OverviewPublishStatus
  /** The author's name, shown for a draft. */
  authorName: string | null
  /** When a scheduled changelog goes out (ISO), shown in place of the author. */
  scheduledAt: string | null
}

export type OverviewSectionState = {
  enabled: boolean
  /** Why the section is missing, as a code the page words in its language. */
  error: 'load_failed' | null
}

export type AdminOverviewData = {
  hasRealData?: boolean
  metrics: OverviewMetric[]
  attention: OverviewAttentionItem[]
  momentum: OverviewMomentumItem[]
  changelog: OverviewPublishItem[]
  helpCenter: OverviewPublishItem[]
  sections: {
    support: OverviewSectionState
    feedback: OverviewSectionState
    changelog: OverviewSectionState
    helpCenter: OverviewSectionState
    status: OverviewSectionState
  }
}

export function ownerInitials(name: string | null | undefined): string | null {
  if (!name?.trim()) return null
  const value = getInitials(name)
  return value === '?' ? null : value
}

/** A conversation's subject, else its last message's text; null when it has neither. */
export function conversationTitle(subject: string | null, preview: string | null): string | null {
  return subject?.trim() || preview?.trim() || null
}

/**
 * Reason for a waiting conversation. Priority is the real enum; Unassigned is
 * assignedAgentPrincipalId IS NULL; otherwise the row is in the queue because
 * waitingSince IS NOT NULL.
 */
export function supportAttentionReason(input: {
  priority: ConversationPriority
  assigned: boolean
}): { reason: OverviewReason; tone: OverviewReasonTone } {
  if (input.priority === 'urgent' || input.priority === 'high') {
    return { reason: { kind: 'priority', priority: input.priority }, tone: 'urgent' }
  }
  if (!input.assigned) return { reason: { kind: 'unassigned' }, tone: 'neutral' }
  return { reason: { kind: 'waiting' }, tone: 'neutral' }
}

/**
 * Urgency still leads; after that the viewer's own conversations, then the
 * unassigned ones nobody has picked up, then the rest of the team's queue.
 */
export function supportAttentionRank(input: {
  priority: ConversationPriority
  assigned: boolean
  mine: boolean
}): number {
  if (input.priority === 'urgent') return 0
  if (input.priority === 'high') return 1
  if (input.mine) return 2
  if (!input.assigned) return 3
  return 4
}

/** Stable: the viewer's items first, everything else in its existing order. */
export function viewerFirst<T extends { mine: boolean }>(items: T[]): T[] {
  return [...items].sort((a, b) => Number(b.mine) - Number(a.mine))
}

/** Round-robin kinds so one product cannot fill the whole queue. Support still leads. */
export function mixAttention(
  groups: OverviewAttentionItem[][],
  limit: number
): OverviewAttentionItem[] {
  const queues = groups.map((group) => [...group])
  const mixed: OverviewAttentionItem[] = []
  while (mixed.length < limit) {
    let added = false
    for (const queue of queues) {
      const next = queue.shift()
      if (!next) continue
      mixed.push(next)
      added = true
      if (mixed.length >= limit) break
    }
    if (!added) break
  }
  return mixed
}
