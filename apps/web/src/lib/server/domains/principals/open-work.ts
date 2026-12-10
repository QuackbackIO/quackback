/**
 * How much open work a teammate owns, for the Remove teammate dialog: once
 * they are removed, these items read as unassigned.
 */
import type { PrincipalId } from '@quackback/ids'
import {
  and,
  count,
  db,
  eq,
  inArray,
  isNull,
  ne,
  sql,
  conversations,
  ticketConversations,
  tickets,
  ticketStatuses,
} from '@/lib/server/db'
import { notTestPrincipal } from '@/lib/server/test-data'

/**
 * Open conversations plus open tickets the person is the stored owner of. A
 * customer ticket linked to a conversation is one item with it, as in the
 * inbox, so only standalone tickets count on the ticket side. A customer's
 * test thread is not work.
 */
export async function countOpenWorkOwnedBy(principalId: PrincipalId): Promise<number> {
  const [[conversationCount], [ticketCount]] = await Promise.all([
    db
      .select({ n: count() })
      .from(conversations)
      .where(
        and(
          eq(conversations.assignedAgentPrincipalId, principalId),
          ne(conversations.status, 'closed'),
          notTestPrincipal(conversations.visitorPrincipalId)
        )
      ),
    db
      .select({ n: count() })
      .from(tickets)
      .where(
        and(
          eq(tickets.assigneePrincipalId, principalId),
          isNull(tickets.deletedAt),
          inArray(
            tickets.statusId,
            db
              .select({ id: ticketStatuses.id })
              .from(ticketStatuses)
              .where(ne(ticketStatuses.category, 'closed'))
          ),
          sql`not (${tickets.type} = 'customer' and exists (select 1 from ${ticketConversations} tc where tc.ticket_id = ${tickets.id}))`,
          notTestPrincipal(tickets.requesterPrincipalId)
        )
      ),
  ])
  return Number(conversationCount?.n ?? 0) + Number(ticketCount?.n ?? 0)
}
