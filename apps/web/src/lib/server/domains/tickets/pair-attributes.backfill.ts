import { createId, toUuid, type ConversationId } from '@quackback/ids'
import {
  conversationAttributeDefinitions,
  conversations,
  eq,
  principal,
  sql,
  ticketConversations,
  tickets,
  ticketStatuses,
  type Transaction,
} from '@/lib/server/db'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { BatchedBackfill } from '@/lib/server/backfills/batched'
import { attributeKeys, attributePairs, attributePatch } from './pair-attributes'

const NAME = 'pair-attributes'
const clearedKey = (id: ConversationId) => `backfill:${NAME}:cleared:${id}`

// An unset leaves no timestamp to beat the old ticket value. Remember only
// keys cleared before the walk finishes, under the same conversation lock.
export async function rememberPairClear(tx: Transaction, id: ConversationId, key: string) {
  const { walkKeys, DURABLE_KV_TTL_SECONDS } = await import('@/lib/server/backfills/batched')
  const options = { executor: tx }
  if (await kvGet(walkKeys(NAME).done, options)) return
  const [pair] = await attributePairs(tx, eq(conversations.id, id))
  if (!pair?.ticketValues || !Object.hasOwn(pair.ticketValues, key)) return
  const marker = clearedKey(id)
  const keys = (await kvGet<string[]>(marker, options)) ?? []
  if (!keys.includes(key)) await kvSet(marker, [...keys, key], DURABLE_KV_TTL_SECONDS, options)
}

export const pairAttributesBackfill: BatchedBackfill = {
  name: NAME,
  requiresMigration: '0378_pair_attributes',
  table: 'tickets',
  batchSize: 250,
  pauseMs: 50,
  async step(tx, { fromId, toId }) {
    const pairs = await attributePairs(
      tx,
      sql`
        ${tickets.id} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${tickets.id} > ${fromId}::uuid)
        AND ${tickets.customAttributes} <> '{}'::jsonb
        AND ${ticketConversations.createdAt} <= (
          SELECT value::timestamptz FROM upgrade_state WHERE key = 'pair_attributes_cutoff'
        )
      `
    )
      .orderBy(conversations.id)
      .for('no key update', { of: conversations })
    if (!pairs.length) return
    const keys = await attributeKeys(tx)
    // A fresh snapshot after waiting on the row locks sees any clears.
    const markers = pairs.map((pair) => clearedKey(pair.conversationId))
    const cleared = getExecuteRows<{ key: string; value: string[] }>(
      await tx.execute(sql`
        SELECT key, value FROM kv_store WHERE workspace_key = ${currentWorkspaceNamespace()}
          AND key IN (SELECT jsonb_array_elements_text(${JSON.stringify(markers)}::jsonb))
          AND expires_at > now()
      `)
    )
    const skipped = new Map(cleared.map((row) => [row.key, row.value]))
    const patches: Record<string, unknown> = {}
    for (const pair of pairs) {
      const patch = attributePatch(pair.ticketValues, pair.conversationValues, keys)
      for (const key of skipped.get(clearedKey(pair.conversationId)) ?? []) delete patch[key]
      if (Object.keys(patch).length) patches[toUuid(pair.conversationId)] = patch
    }
    if (!Object.keys(patches).length) return
    await tx.execute(sql`
      UPDATE conversations c SET custom_attributes = c.custom_attributes || p.value
      FROM jsonb_each(${JSON.stringify(patches)}::jsonb) p
      WHERE c.id = p.key::uuid
    `)
  },
  async fixture(db, { ticketUpdatedAt }) {
    const [status] = await db.select({ id: ticketStatuses.id }).from(ticketStatuses).limit(1)
    const [visitor] = await db
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: ticketUpdatedAt })
      .returning()
    const key = createId('ticket')
    await db
      .insert(conversationAttributeDefinitions)
      .values({ key, label: 'Tier', fieldType: 'text' })
    const [ticket] = await db
      .insert(tickets)
      .values({
        title: 'Pair',
        statusId: status.id,
        updatedAt: ticketUpdatedAt,
        customAttributes: {
          [key]: { v: 'new', src: 'teammate', at: ticketUpdatedAt.toISOString() },
        },
      })
      .returning()
    const [chat] = await db
      .insert(conversations)
      .values({ channel: 'messenger', visitorPrincipalId: visitor.id, updatedAt: ticketUpdatedAt })
      .returning()
    await db.insert(ticketConversations).values({
      ticketId: ticket.id,
      conversationId: chat.id,
      ticketType: 'customer',
      createdAt: ticketUpdatedAt,
    })
    return async (check) => {
      const [saved] = await check.select().from(conversations).where(eq(conversations.id, chat.id))
      return (
        saved.updatedAt?.getTime() === ticketUpdatedAt.getTime() &&
        JSON.stringify(saved.customAttributes[key]) === JSON.stringify(ticket.customAttributes[key])
      )
    }
  },
}
