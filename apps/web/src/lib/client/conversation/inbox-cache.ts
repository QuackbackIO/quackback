/**
 * The shapes of the cached inbox list pages, shared by the modules that patch
 * them in place (inbox-read.ts, inbox-removal.ts) and the inbox route.
 */
import type { SortField } from '@/lib/shared/conversation/field-sort'
import type { ConversationDTO } from '@/lib/shared/conversation/types'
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

/** The one type all of these tickets have, or undefined when they differ, have
 *  none, or one of them is no longer in the list. */
export function sharedTicketTypeId(ticketIds: string[], items: InboxItemDTO[]) {
  const typeIds = new Set(
    ticketIds.map((id) => {
      const row = items.find((item) => itemRefId(item) === id)
      return row?.kind === 'ticket' ? row.ticket.ticketType?.id : undefined
    })
  )
  return typeIds.size === 1 ? [...typeIds][0] : undefined
}
