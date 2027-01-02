/**
 * The shapes of the cached inbox list pages, shared by the modules that patch
 * them in place (inbox-read.ts, inbox-removal.ts) and the inbox route.
 */
import type { SortField } from '@/lib/shared/conversation/field-sort'
import type { ConversationDTO } from '@/lib/shared/conversation/types'
import type { TicketId, TicketTypeId } from '@quackback/ids'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'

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

/** The tickets behind the selected rows: each row's own, or the one linked to a
 *  conversation. Two rows can lead to the same ticket. `complete` is false when
 *  a row is not in the list, or has no ticket the viewer can open. `typeId` is
 *  the one type they all have, if they do. */
export function selectedTickets(rowIds: Iterable<string>, items: InboxItemDTO[]) {
  const types = new Map<TicketId, TicketTypeId | null>()
  let complete = true
  for (const id of rowIds) {
    const row = items.find(
      (item) =>
        itemRefId(item) === id || (item.kind === 'conversation' && item.linkedTicket?.id === id)
    )
    if (row?.kind === 'ticket') types.set(row.ticket.id, row.ticket.ticketType?.id ?? null)
    else if (row?.linkedTicket) types.set(row.linkedTicket.id, row.linkedTicket.ticketTypeId)
    else complete = false
  }
  const [typeId, ...others] = new Set(types.values())
  return {
    ticketIds: [...types.keys()],
    typeId: complete && others.length === 0 ? (typeId ?? undefined) : undefined,
    complete,
  }
}
