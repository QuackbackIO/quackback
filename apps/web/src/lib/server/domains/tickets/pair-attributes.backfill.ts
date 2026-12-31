import { createId } from '@quackback/ids'
import {
  conversationAttributeDefinitions,
  conversations,
  eq,
  principal,
  sql,
  ticketConversations,
  tickets,
  ticketStatuses,
} from '@/lib/server/db'
import type { BatchedBackfill } from '@/lib/server/backfills/batched'
import { attributePairs, copyPendingAttributes, PAIR_ATTRIBUTES_BACKFILL } from './pair-attributes'

export const pairAttributesBackfill: BatchedBackfill = {
  name: PAIR_ATTRIBUTES_BACKFILL,
  requiresMigration: '0377_team_invite_sends',
  table: 'tickets',
  batchSize: 250,
  pauseMs: 50,
  async step(tx, { fromId, toId }) {
    const pairs = await attributePairs(
      tx,
      sql`
        ${tickets.id} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${tickets.id} > ${fromId}::uuid)
        AND ${tickets.customAttributes} <> '{}'::jsonb
      `
    )
      .orderBy(conversations.id)
      .for('no key update', { of: conversations })
    if (pairs.length) await copyPendingAttributes(tx, pairs)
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
