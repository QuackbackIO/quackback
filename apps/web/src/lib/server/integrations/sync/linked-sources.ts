import type {
  ConversationId,
  ConversationMessageId,
  PostId,
  PostCommentId,
  TicketId,
} from '@quackback/ids'
import {
  and,
  boards,
  conversationMessages,
  conversations,
  db,
  eq,
  inArray,
  isNull,
  postComments,
  posts,
  tickets,
} from '@/lib/server/db'
import { conversationFilter } from '@/lib/server/policy/conversations'
import { canViewPost } from '@/lib/server/policy/posts'
import { ticketFilter } from '@/lib/server/policy/tickets'
import { notTestConversation, notTestPrincipal, notTestTicket } from '@/lib/server/test-data'
import type { Actor } from '@/lib/server/policy/types'
import type { SyncOperation } from './types'

export type SyncReference = Pick<SyncOperation, 'sourceType' | 'sourceId'> &
  Partial<Pick<SyncOperation, 'kind'>>
export type SyncSource = { id: string; title: string }

async function visibleTickets(ids: TicketId[], actor: Actor) {
  const visible = ids.length
    ? await db
        .select({ id: tickets.id, title: tickets.title })
        .from(tickets)
        .where(and(inArray(tickets.id, ids), notTestTicket(tickets.id), ticketFilter(actor)))
    : []
  return new Map<string, SyncSource>(visible.map((ticket) => [ticket.id, ticket]))
}

// A child can only supply its parent ID. Always resolve the parent through
// the same visibility checks used for direct links. Both authors matter.
async function visibleComments(ids: PostCommentId[]) {
  const rows = ids.length
    ? await db
        .select({ id: postComments.id, parent: postComments.postId })
        .from(postComments)
        .where(
          and(
            inArray(postComments.id, ids),
            isNull(postComments.deletedAt),
            eq(postComments.isPrivate, false),
            notTestPrincipal(postComments.principalId)
          )
        )
    : []
  return new Map<string, PostId>(rows.map((row) => [row.id, row.parent]))
}

async function visibleMessages(ids: ConversationMessageId[]) {
  const rows = ids.length
    ? await db
        .select({
          id: conversationMessages.id,
          conversationId: conversationMessages.conversationId,
          ticketId: conversationMessages.ticketId,
        })
        .from(conversationMessages)
        .where(
          and(
            inArray(conversationMessages.id, ids),
            isNull(conversationMessages.deletedAt),
            eq(conversationMessages.isInternal, false),
            notTestPrincipal(conversationMessages.principalId),
            notTestTicket(conversationMessages.ticketId)
          )
        )
    : []
  const conversationOf = new Map<string, ConversationId>()
  // A reply on a ticket's own thread is the ticket's to show.
  const ticketOf = new Map<string, TicketId>()
  for (const row of rows) {
    if (row.ticketId) ticketOf.set(row.id, row.ticketId)
    else if (row.conversationId) conversationOf.set(row.id, row.conversationId)
  }
  return { conversationOf, ticketOf }
}

async function visibleConversations(ids: ConversationId[], actor: Actor) {
  const rows = ids.length
    ? await db
        .select({ id: conversations.id, subject: conversations.subject })
        .from(conversations)
        .where(
          and(
            inArray(conversations.id, ids),
            notTestConversation(conversations.id),
            conversationFilter(actor)
          )
        )
    : []
  return new Map<string, SyncSource>(
    rows.map((row) => [row.id, { id: row.id, title: row.subject || 'Support conversation' }])
  )
}

async function visiblePosts(ids: PostId[], actor: Actor) {
  const rows = ids.length
    ? await db
        .select({
          id: posts.id,
          title: posts.title,
          deletedAt: posts.deletedAt,
          moderationState: posts.moderationState,
          principalId: posts.principalId,
          access: boards.access,
        })
        .from(posts)
        .innerJoin(boards, eq(posts.boardId, boards.id))
        .where(
          and(inArray(posts.id, ids), isNull(boards.deletedAt), notTestPrincipal(posts.principalId))
        )
    : []
  const allowed = new Map<string, { source: SyncSource; deleted: boolean }>()
  for (const post of rows) {
    if (!canViewPost(actor, post, { access: post.access }).allowed) continue
    allowed.set(post.id, {
      source: { id: post.id, title: post.deletedAt ? 'Deleted feedback' : post.title },
      deleted: !!post.deletedAt,
    })
  }
  return allowed
}

/** Resolve one viewer's page in input order. A null entry is hidden.
 * Undefined leaves another source type to its own resolver. */
export async function linkedSyncSources(
  operations: readonly SyncReference[],
  actor: Actor
): Promise<(SyncSource | null | undefined)[]> {
  const ids = <T extends string>(type: string, parents: Iterable<T> = []) => {
    const found = new Set<T>(parents)
    for (const op of operations) if (op.sourceType === type) found.add(op.sourceId as T)
    return [...found]
  }
  const comments = await visibleComments(ids<PostCommentId>('comment'))
  const messages = await visibleMessages(ids<ConversationMessageId>('message'))
  const ticketRows = await visibleTickets(ids('ticket', messages.ticketOf.values()), actor)
  const chats = await visibleConversations(
    ids('conversation', messages.conversationOf.values()),
    actor
  )
  const feedback = await visiblePosts(ids('post', comments.values()), actor)
  return operations.map((op) => {
    const id = op.sourceId
    switch (op.sourceType) {
      case 'ticket':
        return ticketRows.get(id) ?? null
      case 'conversation':
        return chats.get(id) ?? null
      case 'message': {
        const ticket = messages.ticketOf.get(id)
        if (ticket) return ticketRows.get(ticket) ?? null
        const parent = messages.conversationOf.get(id)
        return parent ? (chats.get(parent) ?? null) : null
      }
      case 'post':
      case 'comment': {
        const parent = op.sourceType === 'post' ? id : comments.get(id)
        const post = parent ? feedback.get(parent) : undefined
        if (!post) return null
        // Only a direct archive operation may keep a deleted selection.
        if (post.deleted && !(op.sourceType === 'post' && op.kind === 'archive')) return null
        return post.source
      }
      default:
        return undefined
    }
  })
}
