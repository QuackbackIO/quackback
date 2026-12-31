import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  conversationAttributeDefinitions,
  conversations,
  eq,
  sql,
  ticketConversations,
  tickets,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

const schema = 'attribute_scope_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 4,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema },
})
const db = createDbFromSql(pool)
const dispatch = vi.fn()
let setAttribute: typeof import('../set-attribute.service').setConversationAttribute

beforeAll(async () => {
  // The assignment must commit on a second connection. Use isolated tables
  // instead of the single-transaction fixture and never switch a shared row.
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'conversations',
    'tickets',
    'ticket_conversations',
    'events',
    'job_queue',
    'kv_store',
    'conversation_attribute_definitions',
    'team_members',
    'principal',
  ]) {
    await pool`create table ${pool(table)} (like public.${pool(table)} including all)`
  }
  await db
    .insert(conversationAttributeDefinitions)
    .values({ key: 'plan', label: 'Plan', fieldType: 'text' })
  vi.doMock('@/lib/server/db', async () => ({
    ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
    db,
  }))
  vi.doMock('@/lib/server/events/dispatch', () => ({
    dispatchConversationAttributeChanged: dispatch,
  }))
  // These tables hold what the locks need, not what a broadcast reads.
  vi.doMock('../../tickets/ticket-intake.service', () => ({ publishTicketUpdated: vi.fn() }))
  setAttribute = (await import('../set-attribute.service')).setConversationAttribute
})
afterAll(async () => {
  vi.doUnmock('@/lib/server/db')
  vi.doUnmock('@/lib/server/events/dispatch')
  vi.doUnmock('../../tickets/ticket-intake.service')
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

it.each(['conversation', 'ticket', 'pair'] as const)(
  'rechecks the assignment when an attribute write waits for a %s handoff',
  async (kind) => {
    const viewer: Actor = {
      role: 'member',
      principalId: createId('principal'),
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([
        'conversation.view',
        'conversation.set_attributes',
        'ticket.view',
        'ticket.set_status',
      ]),
    }
    const next = createId('principal')
    const original = { keep: true }
    const target =
      kind === 'conversation'
        ? {
            conversationId: (
              await db
                .insert(conversations)
                .values({
                  visitorPrincipalId: createId('principal'),
                  channel: 'messenger',
                  assignedAgentPrincipalId: viewer.principalId,
                  customAttributes: original,
                })
                .returning({ id: conversations.id })
            )[0]!.id,
          }
        : {
            ticketId: (
              await db
                .insert(tickets)
                .values({
                  title: 'Test',
                  statusId: createId('ticket_status'),
                  assigneePrincipalId: viewer.principalId,
                  customAttributes: original,
                })
                .returning({ id: tickets.id })
            )[0]!.id,
          }

    if (kind === 'pair' && target.ticketId) {
      const [chat] = await db
        .insert(conversations)
        .values({
          visitorPrincipalId: createId('principal'),
          channel: 'messenger',
        })
        .returning()
      await db
        .insert(ticketConversations)
        .values({ ticketId: target.ticketId, conversationId: chat.id, ticketType: 'customer' })
    }

    // The service can read the committed assignment but its UPDATE will wait.
    // Only release the row once Postgres confirms the waiter, without guessing
    // how long the service takes to reach it.
    let pending: Promise<unknown> | undefined
    await db.transaction(async (tx) => {
      const [{ pid }] = getExecuteRows<{ pid: number }>(
        await tx.execute(sql`select pg_backend_pid() as pid`)
      )
      if (target.conversationId) {
        await tx
          .update(conversations)
          .set({ assignedAgentPrincipalId: next })
          .where(eq(conversations.id, target.conversationId))
      } else {
        await tx
          .update(tickets)
          .set({ assigneePrincipalId: next })
          .where(eq(tickets.id, target.ticketId))
      }
      pending = setAttribute(target, 'plan', 'old team', 'teammate', viewer).catch(
        (error: unknown) => error
      )
      await expect
        .poll(
          async () => {
            const [row] = await pool`select exists (
          select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
        ) as waiting`
            return row!.waiting
          },
          { timeout: 5000, interval: 20 }
        )
        .toBe(true)
    })
    await expect(pending).resolves.toMatchObject({
      code: kind === 'conversation' ? 'CONVERSATION_NOT_FOUND' : 'TICKET_NOT_FOUND',
    })
    const rows = target.conversationId
      ? await db
          .select({
            attrs: conversations.customAttributes,
            owner: conversations.assignedAgentPrincipalId,
          })
          .from(conversations)
          .where(eq(conversations.id, target.conversationId))
      : await db
          .select({ attrs: tickets.customAttributes, owner: tickets.assigneePrincipalId })
          .from(tickets)
          .where(eq(tickets.id, target.ticketId))
    expect(rows).toEqual([{ attrs: original, owner: next }])
    expect(dispatch).not.toHaveBeenCalled()
  },
  12000
)

it('records the customer event before a teammate edit that arrives during dispatch', async () => {
  const [chat] = await db
    .insert(conversations)
    .values({ visitorPrincipalId: createId('principal'), channel: 'messenger' })
    .returning()
  const target = { conversationId: chat.id }
  const recorded: string[] = []
  let edit: Promise<unknown> | undefined
  dispatch.mockImplementationOnce(async (_actor, _chat, _key, _value, source, tx) => {
    const [{ pid }] = getExecuteRows<{ pid: number }>(
      await tx.execute(sql`select pg_backend_pid() as pid`)
    )
    edit = setAttribute(target, 'plan', 'growth', 'teammate')
    await expect
      .poll(
        async () => {
          const [row] = await pool`select exists (
          select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
        ) as waiting`
          return row.waiting
        },
        { timeout: 5000, interval: 20 }
      )
      .toBe(true)
    recorded.push(source)
  })
  dispatch.mockImplementationOnce(async (_actor, _chat, _key, _value, source) => {
    recorded.push(source)
  })
  await setAttribute(target, 'plan', 'starter', 'customer')
  await expect(edit).resolves.toMatchObject({ plan: { v: 'growth', src: 'teammate' } })
  expect(recorded).toEqual(['customer', 'teammate'])
}, 12000)

it('follows a link committed while waiting for the ticket and preserves a concurrent conversation edit', async () => {
  const [chat] = await db
    .insert(conversations)
    .values({
      visitorPrincipalId: createId('principal'),
      channel: 'messenger',
    })
    .returning()
  const [ticket] = await db
    .insert(tickets)
    .values({
      title: 'Request',
      statusId: createId('ticket_status'),
    })
    .returning()
  await db
    .insert(conversationAttributeDefinitions)
    .values({ key: 'area', label: 'Area', fieldType: 'text' })
  let pending: Promise<unknown> | undefined
  await db.transaction(async (tx) => {
    const [{ pid }] = getExecuteRows<{ pid: number }>(
      await tx.execute(sql`select pg_backend_pid() as pid`)
    )
    await tx.select().from(conversations).where(eq(conversations.id, chat.id)).for('no key update')
    await tx.select().from(tickets).where(eq(tickets.id, ticket.id)).for('update')
    await tx
      .insert(ticketConversations)
      .values({ ticketId: ticket.id, conversationId: chat.id, ticketType: 'customer' })
    pending = Promise.all([
      setAttribute({ ticketId: ticket.id }, 'plan', 'new', 'teammate'),
      setAttribute({ conversationId: chat.id }, 'area', 'west', 'teammate'),
    ])
    await expect
      .poll(
        async () => {
          const [row] =
            await pool`select count(*)::int as n from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`
          return row.n
        },
        { timeout: 5000, interval: 20 }
      )
      .toBe(2)
  })
  await pending
  const [saved] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(saved.customAttributes).toMatchObject({ plan: { v: 'new' }, area: { v: 'west' } })
  const [original] = await db.select().from(tickets).where(eq(tickets.id, ticket.id))
  expect(original.customAttributes).toEqual({})
  const updates = await pool`
    select jsonb_object_keys(payload->'changes') as field from events
    where type = 'ticket.updated' and entity_id = ${ticket.id}
    order by field`
  expect(updates.map((row) => row.field)).toEqual(['workspace.area', 'workspace.plan'])
}, 12000)
