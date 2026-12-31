import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, toUuid, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  eq,
  events,
  jobQueue,
  principal,
  settings,
  sql,
  ticketActivity,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
  type Ticket,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { findBackfill } from '@/lib/server/backfills/batched'
import { personalContext } from '../../api/__tests__/personal-context'
import { requestAs } from '../../api/__tests__/route-fixture'
import { Route as ticketAttributes } from '@/routes/api/v1/tickets/$ticketId.attributes'
import { Route as conversationAttributes } from '@/routes/api/v1/conversations/$conversationId.attributes'
import { setConversationAttribute } from '../../conversation-attributes/set-attribute.service'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'
import { getTicketForActor } from '../ticket.service'
import { buildTicketContext, ticketToDTO } from '../ticket.dto'
import { linkTicketToConversation } from '../ticket-conversation-link.service'
import { buildRequesterTicketContext, toRequesterTicketDTO } from '../requester-ticket.dto'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/realtime/conversation-channels', async (original) => ({
  ...(await original<typeof import('@/lib/server/realtime/conversation-channels')>()),
  publishTicketEvent: vi.fn(),
}))

const queries: string[] = []
const fixture = await createDbTestFixture({
  logger: {
    logQuery(query) {
      queries.push(query)
    },
  },
})
const old = { v: 'first', src: 'teammate', at: '2025-01-01T00:00:00Z' }
const recent = { v: 'second', src: 'workflow', at: '2025-01-02T00:00:00Z' }
const undated = { v: 'legacy', src: 'teammate' }
const stored = { tier: old, form: 'answer', extra: true }
const hidden = { tier: recent, form: recent, subject: 'private', unknown: recent }
let admin: Actor
let member: Actor
let statusId: Ticket['statusId']
let typeId: Ticket['ticketTypeId']

beforeEach(async () => {
  await fixture.begin()
  vi.mocked(publishTicketEvent).mockClear()
  const [owner, assignee] = await testDb
    .insert(principal)
    .values([
      { type: 'user', role: 'admin', createdAt: new Date() },
      { type: 'user', role: 'member', createdAt: new Date() },
    ])
    .returning()
  admin = {
    principalId: owner.id,
    role: 'admin',
    principalType: 'user',
    permissions: resolveActorPermissions('admin'),
    segmentIds: new Set(),
  }
  member = {
    principalId: assignee.id,
    role: 'member',
    principalType: 'user',
    permissions: new Set(['ticket.view', 'ticket.set_status']),
    segmentIds: new Set(),
  }
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: createId('ticket_status') })
    .returning()
  statusId = status.id
  const [type] = await testDb
    .insert(ticketTypes)
    .values({
      name: 'Request',
      slug: createId('ticket_type'),
      category: 'customer',
      fields: [
        {
          key: 'form',
          label: 'Form',
          type: 'text',
          required: false,
          visibleToCustomer: true,
          order: 0,
        },
        {
          key: 'count',
          label: 'Count',
          type: 'number',
          required: false,
          visibleToCustomer: false,
          order: 1,
        },
        {
          key: 'browser',
          label: 'Browser',
          type: 'select',
          options: ['One', 'Two'],
          required: true,
          visibleToCustomer: false,
          order: 2,
        },
        {
          key: 'checked',
          label: 'Checked',
          type: 'checkbox',
          required: false,
          visibleToCustomer: false,
          order: 3,
        },
        {
          key: 'day',
          label: 'Needed by',
          type: 'date',
          required: false,
          visibleToCustomer: true,
          order: 4,
        },
      ],
    })
    .returning()
  typeId = type.id
  await testDb
    .insert(settings)
    .values({ name: 'Test', slug: createId('workspace'), createdAt: new Date() })
  for (const key of [
    'tier',
    'form',
    'absent',
    'undated',
    'equal',
    'invalid',
    'bare',
    'broken',
    'missing',
  ]) {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key, label: key, fieldType: 'text' })
  }
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function seed(
  ticketValues: Record<string, unknown> = stored,
  chatValues: Record<string, unknown> = hidden,
  type: Ticket['type'] = 'customer'
) {
  const [ticket] = await testDb
    .insert(tickets)
    .values({
      type,
      ticketTypeId: type === 'customer' ? typeId : null,
      statusId,
      title: 'Request',
      assigneePrincipalId: member.principalId,
      customAttributes: ticketValues,
    })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: admin.principalId!,
      channel: 'messenger',
      subject: 'Private subject',
      assignedAgentPrincipalId: admin.principalId,
      customAttributes: chatValues,
    })
    .returning()
  const ticketId = ticket.id
  const conversationId = chat.id
  const link = () =>
    testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: type, createdAt: new Date('2025-01-01') })
  return { ticket, chat, ticketId, conversationId, link }
}

async function changes(id: ConversationId) {
  return testDb
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.entityId, id), eq(events.type, 'conversation.attribute_changed')))
    .orderBy(events.id)
}

async function chatRow(id: ConversationId) {
  return testDb.query.conversations.findFirst({ where: eq(conversations.id, id) })
}

it('keeps form answers separate and loads only defined workspace values for a page', async () => {
  const a = await seed()
  const b = await seed(stored, {})
  await a.link()
  await b.link()
  queries.length = 0
  const context = await buildTicketContext([a.ticket, b.ticket])
  const first = ticketToDTO(a.ticket, context)
  expect(first.customAttributes).toEqual({ tier: recent, form: recent, extra: true })
  expect(first.fieldValues).toEqual({ form: 'answer', extra: true })
  expect(ticketToDTO(b.ticket, context).customAttributes).toEqual({ form: 'answer', extra: true })
  expect(
    queries.filter((q) => q.includes('"conversations"') && q.includes('custom_attributes'))
  ).toHaveLength(1)
  const requester = toRequesterTicketDTO(a.ticket, await buildRequesterTicketContext([a.ticket]))
  expect(requester.customAttributes).toEqual({ form: 'answer' })
})

it('lets a ticket-only teammate edit one shared value, clear it and fall back on permanent deletion', async () => {
  const { ticketId, conversationId, link } = await seed()
  await link()
  const saved = await setConversationAttribute({ ticketId }, 'tier', 'edited', 'teammate', member)
  expect(saved).toEqual({
    tier: expect.objectContaining({ v: 'edited', src: 'teammate' }),
    form: recent,
    extra: true,
  })
  expect((await chatRow(conversationId))?.customAttributes.tier).toEqual(saved.tier)
  expect((await getTicketForActor(ticketId, member)).customAttributes).toEqual(saved)
  await setConversationAttribute({ conversationId }, 'tier', 'again', 'teammate', admin)
  expect((await getTicketForActor(ticketId, member)).customAttributes.tier).toMatchObject({
    v: 'again',
  })
  await setConversationAttribute({ ticketId }, 'tier', null, 'teammate', member)
  expect((await getTicketForActor(ticketId, member)).customAttributes).not.toHaveProperty('tier')
  expect((await changes(conversationId)).map((row) => row.payload)).toMatchObject(
    ['edited', 'again', null].map((value) => ({
      key: 'tier',
      source: 'teammate',
      value,
      conversationId,
    }))
  )
  const dispatches = await testDb
    .select({ id: events.id })
    .from(events)
    .innerJoin(jobQueue, sql`${jobQueue.payload}->>'eventId' = ${events.eventId}`)
    .where(
      and(
        eq(events.entityId, conversationId),
        eq(events.type, 'conversation.attribute_changed'),
        eq(jobQueue.queue, 'event-dispatch')
      )
    )
  expect(dispatches).toHaveLength(3)
  await testDb.delete(conversations).where(eq(conversations.id, conversationId))
  expect((await getTicketForActor(ticketId, member)).customAttributes).toEqual(stored)
})

it('returns just the ticket id and values through REST with ticket permissions only', async () => {
  const { ticketId, conversationId, link } = await seed()
  await link()
  const auth = personalContext(['write:chat'], 'ticket.view', 'ticket.set_status')
  auth.scopePrincipalId = member.principalId!
  const route = { params: { ticketId }, path: `tickets/${ticketId}/attributes` }
  const denied = await requestAs(conversationAttributes, auth, {
    params: { conversationId },
    path: `conversations/${conversationId}/attributes`,
  })
  expect(denied.status).toBe(403)
  const read = await requestAs(ticketAttributes, auth, route)
  expect(await read.json()).toEqual({
    data: {
      id: ticketId,
      customAttributes: { tier: recent, form: recent, extra: true },
      fieldValues: { form: 'answer', extra: true },
    },
  })
  const edit = await requestAs(ticketAttributes, auth, {
    ...route,
    method: 'PATCH',
    body: { key: 'form', value: 'edit' },
  })
  expect(await edit.json()).toEqual({
    data: {
      id: ticketId,
      customAttributes: { tier: recent, form: expect.objectContaining({ v: 'edit' }), extra: true },
    },
  })
  expect((await chatRow(conversationId))?.customAttributes.form).toMatchObject({ v: 'edit' })
  await testDb.update(tickets).set({ assigneePrincipalId: null }).where(eq(tickets.id, ticketId))
  await expect(
    setConversationAttribute({ ticketId }, 'tier', 'lost', 'teammate', member)
  ).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND', message: 'Ticket not found' })
  expect(await changes(conversationId)).toHaveLength(1)
})

it.each(['customer', 'back_office', 'tracker'] as const)(
  'keeps an unpaired %s write local',
  async (type) => {
    const { ticketId, conversationId, link } = await seed(stored, hidden, type)
    if (type !== 'customer') await link()
    await setConversationAttribute({ ticketId }, 'tier', 'local', 'teammate', member)
    expect((await getTicketForActor(ticketId, member)).customAttributes).toMatchObject({
      tier: { v: 'local' },
      form: 'answer',
    })
    expect((await chatRow(conversationId))?.customAttributes).toEqual(hidden)
    expect(await changes(conversationId)).toHaveLength(0)
  }
)

const source = {
  tier: recent,
  form: 'answer',
  absent: undated,
  undated: old,
  equal: undated,
  invalid: { ...old, at: 'bad' },
  bare: 'legacy',
  broken: { src: 'ai' },
  missing: old,
  unknown: recent,
}
const destination = {
  tier: old,
  form: recent,
  undated: undated,
  equal: { ...undated, v: 'keep' },
  invalid: recent,
  missing: recent,
}
const merged = { ...destination, tier: recent, absent: undated, undated: old }

it.each([
  [source, destination, merged],
  [{ tier: old }, {}, { tier: old }],
  [{}, { tier: recent }, { tier: recent }],
  [{}, {}, {}],
])('merges only newer or absent workspace fields during link %#', async (from, to, expected) => {
  const { ticketId, conversationId } = await seed(from, to)
  await linkTicketToConversation(ticketId, conversationId, admin)
  expect((await chatRow(conversationId))?.customAttributes).toEqual(expected)
  expect(
    (await testDb.query.tickets.findFirst({ where: eq(tickets.id, ticketId) }))?.customAttributes
  ).toEqual(from)
  expect(await changes(conversationId)).toHaveLength(0)
})

it('copies live pairs in batches twice without touching timestamps, tickets or events', async () => {
  const pair = await seed(source, destination)
  const deleted = await seed(source, {})
  const standalone = await seed(source, {})
  const internal = await seed(source, {}, 'back_office')
  const tracker = await seed(source, {}, 'tracker')
  const cleared = await seed({ tier: old }, { tier: recent })
  const malformed = await seed(source, {})
  const newLink = await seed(source, {})
  const linked = [pair, deleted, internal, tracker, cleared, malformed]
  for (const item of linked) await item.link()
  await testDb.insert(ticketConversations).values({
    ticketId: newLink.ticketId,
    conversationId: newLink.conversationId,
    ticketType: 'customer',
    createdAt: new Date('2099-01-01'),
  })
  await testDb
    .update(conversations)
    .set({ customAttributes: sql`'null'::jsonb` })
    .where(eq(conversations.id, malformed.conversationId))
  await testDb
    .update(tickets)
    .set({ deletedAt: new Date() })
    .where(eq(tickets.id, deleted.ticketId))
  const migration = findBackfill('pair-attributes')
  expect(migration?.requiresMigration).toBe('0378_pair_attributes')
  const statement = readFileSync(
    join(__dirname, '../../../../../../../../packages/db/drizzle/0378_pair_attributes.sql'),
    'utf8'
  )
  await testDb.execute(sql.raw(statement))
  await setConversationAttribute(
    { conversationId: cleared.conversationId },
    'tier',
    null,
    'teammate'
  )
  for (let run = 0; run < 2; run++) {
    await testDb.execute(sql.raw(statement))
    const ids = [...linked, standalone, newLink].map((item) => toUuid(item.ticketId)).sort()
    await testDb.transaction((tx) =>
      migration!.step(tx, { fromId: null, toId: ids[ids.length - 1] })
    )
    expect((await chatRow(malformed.conversationId))?.customAttributes).toBeNull()
    expect(await chatRow(pair.conversationId)).toMatchObject({
      customAttributes: merged,
      updatedAt: pair.chat.updatedAt,
    })
    expect(await testDb.query.tickets.findFirst({ where: eq(tickets.id, pair.ticketId) })).toEqual(
      pair.ticket
    )
    expect(await changes(pair.conversationId)).toHaveLength(0)
    for (const item of [deleted, standalone, internal, tracker, cleared, newLink]) {
      expect((await chatRow(item.conversationId))?.customAttributes).toEqual({})
    }
  }
})

it('runs the registered upgrade fixture on the test database', async () => {
  const migration = findBackfill('pair-attributes')!
  const verify = await migration.fixture(testDb, { ticketUpdatedAt: new Date('2025-05-01') })
  expect(await verify(testDb)).toBe(false)
  await testDb.transaction((tx) =>
    migration.step(tx, { fromId: null, toId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' })
  )
  expect(await verify(testDb)).toBe(true)
})

function fields(ticketId: Ticket['id']) {
  const auth = personalContext(['write:chat'], 'ticket.view', 'ticket.set_status')
  auth.scopePrincipalId = member.principalId!
  auth.principalId = admin.principalId!
  auth.apiKey.principalId = auth.principalId
  const route = { params: { ticketId }, path: `tickets/${ticketId}/attributes` }
  const row = async () => (await testDb.select().from(tickets).where(eq(tickets.id, ticketId)))[0]!
  return {
    auth,
    row,
    read: () => requestAs(ticketAttributes, auth, route),
    edit: (key: string, value: unknown) =>
      requestAs(ticketAttributes, auth, {
        ...route,
        method: 'PATCH',
        body: { kind: 'field', key, value },
      }),
    history: () =>
      testDb.select().from(ticketActivity).where(eq(ticketActivity.ticketId, ticketId)),
    customer: async () => {
      const ticket = await row()
      return toRequesterTicketDTO(ticket, await buildRequesterTicketContext([ticket]))
    },
  }
}

it('edits bare answers through ticket-only REST and keeps the paired workspace value private from customers', async () => {
  const { ticketId, conversationId, link } = await seed({ form: 'before', count: 1 })
  await link()
  const api = fields(ticketId)
  const before = await api.customer()
  expect(before.customAttributes).toEqual({ form: 'before' })
  const response = await api.edit('form', 'after')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    data: {
      id: ticketId,
      fieldValues: { form: 'after', count: 1 },
      customAttributes: { form: recent, tier: recent, count: 1 },
    },
  })
  expect((await api.edit('count', '2')).status).toBe(200)
  expect((await api.row()).customAttributes).toEqual({ form: 'after', count: 2 })
  expect(await (await api.read()).json()).toMatchObject({
    data: { fieldValues: { form: 'after', count: 2 }, customAttributes: { form: recent } },
  })
  expect((await chatRow(conversationId))?.customAttributes).toEqual(hidden)
  expect(await api.customer()).toEqual({ ...before, customAttributes: { form: 'after' } })
  expect(await changes(conversationId)).toEqual([])
  expect(await api.history()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'field.changed',
        principalId: api.auth.principalId,
        metadata: { key: 'form', label: 'Form', from: 'before', to: 'after' },
      }),
      expect.objectContaining({
        type: 'field.changed',
        metadata: { key: 'count', label: 'Count', from: 1, to: 2 },
      }),
    ])
  )
  expect(await api.history()).toHaveLength(2)
  expect(publishTicketEvent).toHaveBeenLastCalledWith(
    ticketId,
    expect.objectContaining({
      kind: 'ticket_updated',
      ticket: expect.objectContaining({ fieldValues: { form: 'after', count: 2 } }),
    }),
    expect.anything()
  )
})

it('fills and clears a standalone field, skipping identical saves and repeated clears', async () => {
  const { ticketId } = await seed()
  const api = fields(ticketId)
  expect((await api.edit('checked', false)).status).toBe(200)
  expect((await api.row()).customAttributes).toEqual({ ...stored, checked: false })
  expect((await api.edit('checked', null)).status).toBe(200)
  expect((await api.row()).customAttributes).toEqual(stored)
  await testDb
    .update(tickets)
    .set({ updatedAt: new Date('2025-01-01') })
    .where(eq(tickets.id, ticketId))
  const before = await api.row()
  expect((await api.edit('form', 'answer')).status).toBe(200)
  expect((await api.edit('checked', null)).status).toBe(200)
  expect(await api.row()).toEqual(before)
  expect(await api.history()).toHaveLength(2)
  expect(await api.history()).toContainEqual(
    expect.objectContaining({
      metadata: { key: 'checked', label: 'Checked', from: false, to: null },
    })
  )
  expect(publishTicketEvent).toHaveBeenCalledTimes(2)
})

it.each([
  ['browser', null, 'Browser is required'],
  ['browser', 'Three', 'Browser is not a valid option'],
  ['day', '2026-02-31', 'Needed by must be a valid date'],
  ['count', true, 'Count must be a number'],
  ['form', 12, 'Form must be text'],
  ['checked', 'maybe', 'Checked must be true or false'],
  ['unknown', 'value', 'Unknown ticket field'],
] as const)('rejects invalid %s answers (%s)', async (key, value, message) => {
  const { ticketId, ticket } = await seed()
  const api = fields(ticketId)
  const response = await api.edit(key, value)
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    error: { message: expect.stringContaining(message) },
  })
  expect(await api.row()).toEqual(ticket)
  expect(await api.history()).toEqual([])
})

it.each([old, { v: 'unknown', src: 'legacy' }, ['value'], 23])(
  'protects a conflicting ticket slot %# even on clear',
  async (value) => {
    const { ticketId, ticket } = await seed({ form: value })
    const api = fields(ticketId)
    for (const next of [null, 'edit']) {
      const response = await api.edit('form', next)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: { message: expect.stringContaining('already in use') },
      })
    }
    expect(await api.row()).toEqual(ticket)
    expect(await api.history()).toEqual([])
  }
)

it('refuses archived types and enforces ticket permissions', async () => {
  const { ticketId, ticket } = await seed()
  const api = fields(ticketId)
  await testDb.update(ticketTypes).set({ deletedAt: new Date() }).where(eq(ticketTypes.id, typeId!))
  const response = await api.edit('form', 'edit')
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    error: { message: expect.stringContaining('archived') },
  })
  api.auth.permissions = new Set(['ticket.view'])
  expect((await api.edit('form', 'edit')).status).toBe(403)
  expect(await api.row()).toEqual(ticket)
  expect(await api.history()).toEqual([])
})

it('refuses to patch a malformed ticket value map', async () => {
  const { ticketId } = await seed()
  const api = fields(ticketId)
  await testDb
    .update(tickets)
    .set({ customAttributes: sql`'[]'::jsonb` })
    .where(eq(tickets.id, ticketId))
  expect((await api.edit('form', 'test')).status).toBe(400)
  expect((await api.row()).customAttributes).toEqual([])
  expect(await api.history()).toEqual([])
})
