/**
 * Publishing a workflow and archiving a field it uses, on separate
 * connections. Whichever takes the field first, no live workflow is left on an
 * archived field, and neither waits for the other for ever.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { conversationAttributeDefinitions, eq, ticketTypes, workflows } from '@/lib/server/db'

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
vi.mock('@/lib/server/domains/plan-limits/plan-limits.cache', async (original) => ({
  ...(await original<object>()),
  invalidatePlanLimits: vi.fn(),
}))

import { archiveConversationAttribute } from '../../conversation-attributes/conversation-attribute.service'
import { updateTicketType } from '../../tickets/ticket-type.service'
import { setWorkflowStatus } from '../workflow.service'

const schema = 'field_archive_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 4,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: `${schema}, public`, application_name: schema.slice(0, 60) },
})
const db = createDbFromSql(pool)
state.db = db

beforeAll(async () => {
  await pool`create schema ${pool(schema)}`
  for (const table of ['ticket_types', 'workflows', 'conversation_attribute_definitions'])
    await pool`create table ${pool(schema)}.${pool(table)} (like public.${pool(table)} including all)`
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
      where application_name = ${schema.slice(0, 60)} and wait_event_type = 'Lock'`
    if (row!.waiting === count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  } while (Date.now() < deadline)
  throw new Error(`Expected ${count} writers to wait for the field`)
}

it.each([
  ['attribute', 'publish'],
  ['attribute', 'archive'],
  ['ticket field', 'publish'],
  ['ticket field', 'archive'],
])('%s: no live workflow is left when %s comes first', async (kind, first) => {
  const key = `f${randomUUID().slice(0, 8)}`
  const typeId = createId('ticket_type')
  const attributeId = createId('conversation_attribute')
  const attribute = kind === 'attribute'
  if (attribute)
    await db
      .insert(conversationAttributeDefinitions)
      .values({ id: attributeId, key, label: 'Due', fieldType: 'date' })
  else
    await db.insert(ticketTypes).values({
      id: typeId,
      name: 'Request',
      slug: key,
      category: 'customer',
      fields: [
        { key, label: 'Due', type: 'date', required: false, visibleToCustomer: false, order: 0 },
      ],
    })
  const [draft] = await db
    .insert(workflows)
    .values({
      name: 'Chase',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'a',
            type: 'action',
            action: {
              type: 'set_field',
              field: attribute ? `workspace.${key}` : `ticket_type.${typeId}.${key}`,
              value: { kind: 'clear' },
            },
          },
        ],
        edges: [{ from: 't', to: 'a' }],
      },
    })
    .returning()
  const writes = {
    publish: () => setWorkflowStatus(draft!.id, 'live'),
    archive: (): Promise<unknown> =>
      attribute
        ? archiveConversationAttribute(attributeId)
        : updateTicketType(typeId, { fields: [] }),
  }
  const order =
    first === 'publish' ? (['publish', 'archive'] as const) : (['archive', 'publish'] as const)
  let results!: Promise<PromiseSettledResult<unknown>[]>
  await pool.begin(async (tx) => {
    if (attribute)
      await tx`select id from conversation_attribute_definitions where key = ${key} for update`
    else await tx`select id from ticket_types where slug = ${key} for update`
    const one = writes[order[0]]()
    one.catch(() => {})
    await waitForWriters(1)
    const two = writes[order[1]]()
    results = Promise.allSettled([one, two])
    await waitForWriters(2)
  })
  const settled = await results
  const published = settled[order.indexOf('publish')]!
  expect(settled[order.indexOf('archive')]!.status).toBe('fulfilled')
  const [row] = await db.select().from(workflows).where(eq(workflows.id, draft!.id))
  if (published.status === 'fulfilled') expect(row!.status).toBe('paused')
  else {
    expect(published.reason).toMatchObject({ code: 'WORKFLOW_FIELD_ARCHIVED' })
    expect(row!.status).toBe('draft')
  }
})
