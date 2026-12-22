import { unionAll } from 'drizzle-orm/pg-core'
import type { ConversationId, ConversationMessageId, TicketId } from '@quackback/ids'
import {
  db,
  conversationMessages as messages,
  and,
  eq,
  or,
  isNull,
  desc,
  sql,
} from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { customerVisibleMessageSql } from './customer-audience'

type Parents =
  | { ticketId: TicketId; conversationId?: ConversationId | null }
  | { conversationId: ConversationId; ticketId?: TicketId | null }

/** Read only the parents authorized by the caller. A message belongs to exactly
 * one of them. PostgreSQL merges the two index scans in (created_at, id) order,
 * preserving microseconds on both sides of a page boundary. Return oldest first. */
export async function readThreadPage(
  { ticketId, conversationId }: Parents,
  {
    before,
    strictCursor,
    includeInternal,
    limit,
  }: {
    before?: string
    strictCursor?: boolean
    includeInternal: boolean
    /** Only internal grounding callers request the entire thread. */
    limit: number | null
  }
) {
  const ticket = ticketId ? eq(messages.ticketId, ticketId) : undefined
  const conversation = conversationId ? eq(messages.conversationId, conversationId) : undefined
  const audience = includeInternal ? undefined : customerVisibleMessageSql()
  const visible = and(isNull(messages.deletedAt), audience)
  if (!ticket && !conversation) throw new Error('Missing thread parent')
  let older: ReturnType<typeof sql> | undefined
  if (before && limit !== null) {
    const [cursor] = await db
      .select({ id: messages.id, at: sql<string>`${messages.createdAt}::text` })
      .from(messages)
      .where(
        and(
          eq(messages.id, before as ConversationMessageId),
          or(ticket, conversation),
          strictCursor ? visible : audience
        )
      )
      .limit(1)
    if (cursor) {
      older = sql`(${messages.createdAt}, ${messages.id}) < (${cursor.at}::timestamptz, ${sql.param(cursor.id, messages.id)})`
    } else if (strictCursor) {
      throw new ValidationError(
        'INVALID_CURSOR',
        'Message cursor unavailable. Restart the thread with the same filters.'
      )
    }
  }
  const scan = (parent: ReturnType<typeof eq>) => {
    const rows = db
      .select()
      .from(messages)
      .where(and(parent, visible, older))
      .orderBy(desc(messages.createdAt), desc(messages.id))
    return limit === null ? rows : rows.limit(limit + 1)
  }
  // At most limit+1 candidates per parent. Avoid materializing either full
  // history for paged reads or sorting by a millisecond-rounded JS Date.
  const newest = () => {
    if (ticket && conversation) {
      const combined = unionAll(scan(ticket), scan(conversation)).orderBy(
        desc(messages.createdAt),
        desc(messages.id)
      )
      return limit === null ? combined : combined.limit(limit + 1)
    }
    return scan((ticket ?? conversation)!)
  }
  const page = await newest()
  const hasMore = limit !== null && page.length > limit
  if (hasMore) page.pop()
  return { page: page.reverse(), hasMore }
}
