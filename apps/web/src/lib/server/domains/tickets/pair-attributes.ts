import type { ConversationId, TicketId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  db,
  eq,
  inArray,
  isNull,
  ticketConversations,
  tickets,
  type Database,
  type Ticket,
  type Transaction,
} from '@/lib/server/db'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import type { JsonValue } from '@/lib/shared/json'

type Values = Record<string, JsonValue>

/** Only live customer pairs share workspace fields. Other links record provenance. */
export function attributePairs(connection: Database | Transaction, condition: SQL) {
  return connection
    .select({
      ticketId: tickets.id,
      conversationId: conversations.id,
      ticketValues: tickets.customAttributes,
      conversationValues: conversations.customAttributes,
    })
    .from(ticketConversations)
    .innerJoin(tickets, eq(tickets.id, ticketConversations.ticketId))
    .innerJoin(conversations, eq(conversations.id, ticketConversations.conversationId))
    .where(
      and(
        condition,
        eq(ticketConversations.ticketType, 'customer'),
        eq(tickets.type, 'customer'),
        isNull(tickets.deletedAt)
      )
    )
}

export function ticketAttributeValues(attributes: Ticket['customAttributes'], shared?: Values) {
  const fieldValues = Object.fromEntries(
    Object.entries(attributes ?? {}).filter(([, value]) => !readAttributeValue(value)?.src)
  ) as Values
  return {
    fieldValues,
    customAttributes: shared ? { ...fieldValues, ...shared } : ((attributes ?? {}) as Values),
  }
}

export async function attributeKeys(connection: Database | Transaction) {
  const rows = await connection
    .select({ key: conversationAttributeDefinitions.key })
    .from(conversationAttributeDefinitions)
  return new Set(rows.map((row) => row.key))
}

/** Never return conversation metadata through a ticket, even on the write response. */
export function sharedValues(attributes: Record<string, unknown>, keys: Set<string>): Values {
  return Object.fromEntries(
    Object.entries(attributes ?? {}).filter(
      ([key, value]) => keys.has(key) && readAttributeValue(value)?.src
    )
  ) as Values
}

export async function loadPairAttributes(rows: Ticket[]) {
  const ids = rows.filter((row) => row.type === 'customer').map((row) => row.id)
  const byTicket = new Map<TicketId, Values>()
  if (!ids.length) return byTicket
  const pairs = await attributePairs(db, inArray(tickets.id, ids))
  if (!pairs.length) return byTicket
  const keys = await attributeKeys(db)
  for (const pair of pairs) {
    byTicket.set(pair.ticketId, sharedValues(pair.conversationValues, keys))
  }
  return byTicket
}

function writtenAt(value: unknown) {
  const at = readAttributeValue(value)?.at
  const time = at ? Date.parse(at) : NaN
  // No real write is dated ahead of now, apart from a little clock drift.
  return Number.isFinite(time) && time <= Date.now() + 60_000 ? time : -Infinity
}

/** Called with the conversation locked. Ties (including two missing dates) stay put. */
export function attributePatch(
  ticket: Record<string, unknown>,
  conversation: Record<string, unknown>,
  keys: Set<string>
) {
  // Leave malformed legacy rows alone without stopping the rest of the batch.
  if (!conversation || typeof conversation !== 'object' || Array.isArray(conversation)) return {}
  return Object.fromEntries(
    Object.entries(sharedValues(ticket, keys)).filter(
      ([key, value]) =>
        !Object.hasOwn(conversation, key) || writtenAt(value) > writtenAt(conversation[key])
    )
  )
}

export async function copyLinkedAttributes(
  tx: Transaction,
  ticket: Ticket,
  conversationId: ConversationId
) {
  if (!Object.values(ticket.customAttributes ?? {}).some((value) => readAttributeValue(value)?.src))
    return
  const [pair] = await attributePairs(tx, eq(tickets.id, ticket.id))
  if (!pair || pair.conversationId !== conversationId) return
  const patch = attributePatch(pair.ticketValues, pair.conversationValues, await attributeKeys(tx))
  if (Object.keys(patch).length) {
    await tx
      .update(conversations)
      .set({ customAttributes: { ...pair.conversationValues, ...patch } })
      .where(eq(conversations.id, conversationId))
  }
}
