/**
 * The competing writes have to commit on independent connections. Keep them in
 * a private schema and wait for real PostgreSQL locks before releasing a row.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { eq, ticketStatuses, ticketTypes, tickets } from '@/lib/server/db'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { createTicketCore } from '../ticket-intake.service'
import {
  archiveTicketType,
  createTicketType,
  restoreTicketType,
  updateTicketType,
} from '../ticket-type.service'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, key) {
        const target = state.db as Record<string | symbol, unknown>
        const value = target[key]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))
vi.mock('../ticket.webhooks', () => ({ emitTicketCreated: vi.fn() }))
vi.mock('../ticket-activity.service', () => ({ recordTicketActivityAwaited: vi.fn() }))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({ publishTicketEvent: vi.fn() }))

const schema = 'ticket_type_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 4,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema, application_name: schema },
})
const db = createDbFromSql(pool)
state.db = db

beforeAll(async () => {
  await pool`create schema ${pool(schema)}`
  // LIKE renames indexes. Preserve the constraint names the service checks.
  await pool`create table ticket_types (like public.ticket_types including defaults)`
  await pool`alter table ticket_types add primary key (id)`
  await pool`alter table ticket_types add constraint ticket_types_slug_unique unique (slug)`
  await pool`create unique index ticket_types_one_default_per_category_uq
    on ticket_types (category) where is_default and deleted_at is null`
  await pool`create table ticket_statuses (like public.ticket_statuses including all)`
  await pool`create table tickets (like public.tickets including all)`
  await pool`alter table tickets add foreign key (ticket_type_id) references ticket_types(id)`
  await db
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: 'open', category: 'open', isDefault: true, position: 0 })
})

afterAll(async () => {
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

async function waitForWriters(count: number) {
  const deadline = Date.now() + 10000
  do {
    const [row] = await pool`select count(*)::int as waiting from pg_stat_activity
      where application_name = ${schema} and wait_event_type = 'Lock'`
    if (row!.waiting === count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  } while (Date.now() < deadline)
  throw new Error(`Expected ${count} writers to reach the locked ticket type`)
}

async function defaults() {
  return (await db.select().from(ticketTypes)).filter((type) => !type.deletedAt && type.isDefault)
}

it.each([false, true])(
  'returns a default conflict to the losing promotion (include each slug: %s)',
  async (withSlug) => {
    const old = await createTicketType({ name: 'Old', category: 'customer', isDefault: true })
    const a = await createTicketType({ name: 'A', category: 'customer' })
    const b = await createTicketType({ name: 'B', category: 'customer' })
    let writes!: Promise<PromiseSettledResult<unknown>[]>
    await pool.begin(async (tx) => {
      await tx`select id from ticket_types where slug = ${old.slug} for update`
      writes = Promise.allSettled(
        [a, b].map(({ id, slug }) =>
          updateTicketType(id, withSlug ? { isDefault: true, slug } : { isDefault: true })
        )
      )
      await waitForWriters(2)
    })
    const results = await writes
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'TICKET_TYPE_DEFAULT_CHANGED' },
    })
    const active = await defaults()
    expect(active).toHaveLength(1)
    expect(active[0]!.id).toBe(results[0]!.status === 'fulfilled' ? a.id : b.id)
  }
)

it('keeps the new default if a promotion wins while restoring the old one', async () => {
  const old = await createTicketType({ name: 'Previous', category: 'customer', isDefault: true })
  const active = await createTicketType({ name: 'Replacement', category: 'customer' })
  await archiveTicketType(old.id)
  let restore!: Promise<PromiseSettledResult<unknown>[]>
  await pool.begin(async (tx) => {
    await tx`select id from ticket_types where slug = ${old.slug} for update`
    restore = Promise.allSettled([restoreTicketType(old.id)])
    await waitForWriters(1)
    await updateTicketType(active.id, { isDefault: true })
  })
  expect(await restore).toMatchObject([
    { status: 'rejected', reason: { code: 'TICKET_TYPE_DEFAULT_CHANGED' } },
  ])
  expect((await restoreTicketType(old.id)).isDefault).toBe(false)
  expect((await defaults()).map(({ id }) => id)).toEqual([active.id])
})

it('checks the category at insert time when a move commits during ticket creation', async () => {
  const type = await createTicketType({ name: 'Moving', category: 'customer' })
  let move!: Promise<PromiseSettledResult<unknown>[]>
  let create!: Promise<PromiseSettledResult<unknown>[]>
  await pool.begin(async (tx) => {
    await tx`select id from ticket_types where slug = ${type.slug} for update`
    move = Promise.allSettled([updateTicketType(type.id, { category: 'tracker' })])
    await waitForWriters(1)
    create = Promise.allSettled([
      createTicketCore(
        { type: 'customer', ticketTypeId: type.id, title: 'Support' },
        {
          principalId: null,
          role: 'admin',
          principalType: 'service',
          segmentIds: new Set(),
          permissions: resolveActorPermissions('admin'),
        }
      ),
    ])
    await waitForWriters(2)
  })
  expect(await move).toMatchObject([{ status: 'fulfilled', value: { category: 'tracker' } }])
  const result = await create
  expect(await db.select().from(tickets).where(eq(tickets.ticketTypeId, type.id))).toHaveLength(0)
  expect(result).toMatchObject([
    { status: 'rejected', reason: { code: 'TICKET_TYPE_CATEGORY_MISMATCH' } },
  ])
})

it('refuses a move when a ticket commits while the move waits for the type', async () => {
  const type = await createTicketType({ name: 'In use', category: 'customer' })
  const [status] = await db.select().from(ticketStatuses)
  let move!: Promise<PromiseSettledResult<unknown>[]>
  await db.transaction(async (tx) => {
    // The foreign key holds a lock on the type. A usage check on another
    // connection cannot see this ticket until the transaction commits.
    await tx.insert(tickets).values({
      title: 'Support',
      type: type.category,
      ticketTypeId: type.id,
      statusId: status!.id,
    })
    move = Promise.allSettled([updateTicketType(type.id, { category: 'tracker' })])
    await waitForWriters(1)
  })
  expect(await move).toMatchObject([
    { status: 'rejected', reason: { code: 'TICKET_TYPE_CATEGORY_LOCKED' } },
  ])
  const saved = await db.select().from(ticketTypes).where(eq(ticketTypes.id, type.id))
  expect(saved).toMatchObject([{ category: 'customer' }])
})
