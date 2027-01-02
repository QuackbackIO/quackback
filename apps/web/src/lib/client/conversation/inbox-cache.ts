/**
 * The shapes of the cached inbox list pages, shared by the modules that patch
 * them in place (inbox-read.ts, inbox-removal.ts) and the inbox route.
 */
import type { SortField } from '@/lib/shared/conversation/field-sort'
import type { ConversationDTO } from '@/lib/shared/conversation/types'
import type { TicketId } from '@quackback/ids'
import { inboxItemRefFromId, type InboxItemDTO } from '@/lib/shared/inbox/items'

/** A unified item-list page (`inboxKeys.items()`). */
export type ItemListPage = { items: InboxItemDTO[] }

/** A legacy conversation-list page (`conversationKeys.agentConversations()`). */
export type ConversationListPage = {
  conversations: ConversationDTO[]
  sortFields?: Record<string, SortField>
}

/** The stable string id of any unified inbox row. */
export function itemRefId(item: InboxItemDTO): string {
  return item.kind === 'conversation' ? item.conversation.id : item.ticket.id
}

/** The one type all of these rows' tickets have, or undefined when they differ or have
 *  none, or when a row is no longer in the list. */
export function sharedTicketTypeId(rowIds: string[], items: InboxItemDTO[]) {
  const typeIds = new Set(
    rowIds.map((id) => {
      const row = items.find((item) => itemRefId(item) === id)
      return row?.kind === 'ticket' ? row.ticket.ticketType?.id : row?.linkedTicket?.ticketTypeId
    })
  )
  return typeIds.size === 1 ? ([...typeIds][0] ?? undefined) : undefined
}

/** The ticket behind each of these rows: the row itself, or the ticket linked to
 *  a conversation. Shorter than `rowIds` when a row has none the viewer can open. */
export function selectedTicketIds(rowIds: Iterable<string>, items: InboxItemDTO[]): TicketId[] {
  const ids: TicketId[] = []
  for (const id of rowIds) {
    const ref = inboxItemRefFromId(id)
    const row = items.find((item) => itemRefId(item) === id)
    if (ref?.kind === 'ticket') ids.push(ref.id)
    else if (row?.kind === 'conversation' && row.linkedTicket) ids.push(row.linkedTicket.id)
  }
  return ids
}
