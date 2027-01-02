import { toUuid, type ConversationId, type TicketId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  db,
  eq,
  inArray,
  isNull,
  sql,
  ticketConversations,
  tickets,
  type Database,
  type Ticket,
  type Transaction,
} from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { ticketOptionName, type TicketFormField } from '@/lib/shared/tickets'
import type { JsonValue } from '@/lib/shared/json'

type Values = Record<string, JsonValue>

export const ticketIdentity = () => ({
  id: tickets.id,
  number: tickets.number,
  type: tickets.type,
  ticketTypeId: tickets.ticketTypeId,
})

export function pairedTicketIdentity(tx: Transaction, conversationId: ConversationId) {
  return tx
    .select(ticketIdentity())
    .from(ticketConversations)
    .innerJoin(tickets, eq(tickets.id, ticketConversations.ticketId))
    .where(livePair(eq(ticketConversations.conversationId, conversationId)))
}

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
    .where(livePair(condition))
}

function livePair(condition: SQL) {
  return and(
    condition,
    eq(ticketConversations.ticketType, 'customer'),
    eq(tickets.type, 'customer'),
    isNull(tickets.deletedAt)
  )
}

export function ticketAttributeValues(
  attributes: Ticket['customAttributes'],
  shared?: Values,
  fields: TicketFormField[] = []
) {
  const fieldValues = Object.fromEntries(
    Object.entries(attributes ?? {}).filter(([, value]) => !readAttributeValue(value)?.src)
  ) as Values
  for (const field of fields) {
    const value = fieldValues[field.key]
    if (typeof value === 'string') fieldValues[field.key] = ticketOptionName(field, value)
  }
  return {
    fieldValues,
    customAttributes: shared
      ? { ...fieldValues, ...shared }
      : ({ ...attributes, ...fieldValues } as Values),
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
  const pending = await pairAttributesPending(db)
  const pairs = await attributePairs(db, inArray(tickets.id, ids))
  if (!pairs.length) return byTicket
  const keys = await attributeKeys(db)
  const patches = pending ? await pairAttributePatches(db, pairs, keys) : undefined
  for (const pair of pairs) {
    const patch = patches?.get(pair.conversationId)
    const shared = sharedValues(pair.conversationValues, keys)
    byTicket.set(pair.ticketId, patch ? { ...shared, ...patch } : shared)
  }
  return byTicket
}

function writtenAt(value: unknown) {
  const at = readAttributeValue(value)?.at
  const time = at ? Date.parse(at) : NaN
  // No real write is dated ahead of now, apart from a little clock drift.
  return Number.isFinite(time) && time <= Date.now() + 60_000 ? time : -Infinity
}

/** Ties (including two missing dates) stay put. */
export function attributePatch(
  ticket: Record<string, unknown>,
  conversation: Record<string, unknown>,
  keys: Set<string>
): Values {
  // Leave malformed legacy rows alone without stopping the rest of the batch.
  if (!conversation || typeof conversation !== 'object' || Array.isArray(conversation)) return {}
  return Object.fromEntries(
    Object.entries(sharedValues(ticket, keys)).filter(
      ([key, value]) =>
        !Object.hasOwn(conversation, key) || writtenAt(value) > writtenAt(conversation[key])
    )
  )
}

type AttributePairs = Awaited<ReturnType<typeof attributePairs>>

export const PAIR_ATTRIBUTES_BACKFILL = 'pair-attributes'
const clearedKey = (id: ConversationId) => `backfill:${PAIR_ATTRIBUTES_BACKFILL}:cleared:${id}`

export async function pairAttributesPending(connection: Database | Transaction) {
  const { walkKeys } = await import('@/lib/server/backfills/batched')
  return (await kvGet(walkKeys(PAIR_ATTRIBUTES_BACKFILL).done, { executor: connection })) === null
}

// Read clears in one batch, in a fresh snapshot after any wait for conversation locks.
async function pairAttributePatches(
  connection: Database | Transaction,
  pairs: AttributePairs,
  keys: Set<string>
) {
  const markers = pairs.map((pair) => clearedKey(pair.conversationId))
  const cleared = getExecuteRows<{ key: string; value: string[] }>(
    await connection.execute(sql`
      SELECT key, value FROM kv_store WHERE workspace_key = ${currentWorkspaceNamespace()}
        AND key IN (SELECT jsonb_array_elements_text(${JSON.stringify(markers)}::jsonb))
        AND expires_at > now()
    `)
  )
  const skipped = new Map(cleared.map((row) => [row.key, row.value]))
  const patches = new Map<ConversationId, Values>()
  for (const pair of pairs) {
    const patch = attributePatch(pair.ticketValues, pair.conversationValues, keys)
    for (const key of skipped.get(clearedKey(pair.conversationId)) ?? []) delete patch[key]
    if (Object.keys(patch).length) patches.set(pair.conversationId, patch)
  }
  return patches
}

// A copy needs the winning answer before the writer has merged the pair.
export async function pendingPairValue(tx: Transaction, id: ConversationId, key: string) {
  if (!(await pairAttributesPending(tx))) return
  const pairs = await attributePairs(tx, eq(conversations.id, id))
  if (!pairs.length) return
  const patch = (await pairAttributePatches(tx, pairs, new Set([key]))).get(id)
  return patch && Object.hasOwn(patch, key) ? patch[key] : undefined
}

// The walk and writes both hold the conversation locks. Copy silently without
// changing the inbox order, even if the following edit is a no-op.
export async function copyPendingAttributes(tx: Transaction, pairs: AttributePairs) {
  // The walk may have finished and a writer cleared a value while we waited for the lock.
  if (!(await pairAttributesPending(tx))) return
  const changes = await pairAttributePatches(tx, pairs, await attributeKeys(tx))
  if (!changes.size) return changes
  const patches = Object.fromEntries([...changes].map(([id, patch]) => [toUuid(id), patch]))
  await tx.execute(sql`
    UPDATE conversations c SET custom_attributes = c.custom_attributes || p.value
    FROM jsonb_each(${JSON.stringify(patches)}::jsonb) p
    WHERE c.id = p.key::uuid
  `)
  return changes
}

// An unset leaves no timestamp to beat the old ticket value.
export async function rememberPairClear(tx: Transaction, id: ConversationId, key: string) {
  const { DURABLE_KV_TTL_SECONDS } = await import('@/lib/server/backfills/batched')
  const options = { executor: tx }
  const marker = clearedKey(id)
  const keys = (await kvGet<string[]>(marker, options)) ?? []
  if (!keys.includes(key)) await kvSet(marker, [...keys, key], DURABLE_KV_TTL_SECONDS, options)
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
