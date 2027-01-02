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
  workflows,
  workflowRuns,
  type Ticket,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { kvDel, kvSet } from '@/lib/server/kv/pg-kv'
import { findBackfill, walkKeys } from '@/lib/server/backfills/batched'
import { personalContext } from '../../api/__tests__/personal-context'
import { requestAs } from '../../api/__tests__/route-fixture'
import { Route as ticketAttributes } from '@/routes/api/v1/tickets/$ticketId.attributes'
import { Route as conversationAttributes } from '@/routes/api/v1/conversations/$conversationId.attributes'
import {
  applyAiClassification,
  setConversationAttribute,
} from '../../conversation-attributes/set-attribute.service'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { webhookEventData } from '@/lib/server/events/hook-utils'
import { applyAction } from '../../workflows/action.executor'
import { claimById, enqueueJob } from '@/lib/server/jobs/job-queue'
import { runWorkflowDispatch } from '../../workflows/workflow-dispatch-queue'
import { createWorkflow } from '../../workflows/workflow.service'
import { setTicketFieldValue } from '../ticket-field.service'
import { getTicketForActor } from '../ticket.service'
import * as pairAttributes from '../pair-attributes'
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
const { attributePatch, loadPairAttributes, pairAttributesPending } = pairAttributes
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
  await kvDel(walkKeys('pair-attributes').done)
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

async function updates(ticketId: Ticket['id']) {
  return testDb
    .select()
    .from(events)
    .where(and(eq(events.entityId, ticketId), eq(events.type, 'ticket.updated')))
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
  const context = await buildTicketContext([a.ticket, b.ticket])
  const first = ticketToDTO(a.ticket, context)
  expect(first.customAttributes).toEqual({ tier: recent, form: recent, extra: true })
  expect(first.fieldValues).toEqual({ form: 'answer', extra: true })
  expect(ticketToDTO(b.ticket, context).customAttributes).toEqual(stored)
  queries.length = 0
  await loadPairAttributes([a.ticket, b.ticket])
  expect(queries.filter((q) => q.includes('kv_store'))).toHaveLength(2)
  expect(
    queries.filter((q) => q.includes('"conversations"') && q.includes('custom_attributes'))
  ).toHaveLength(1)
  const requester = toRequesterTicketDTO(a.ticket, await buildRequesterTicketContext([a.ticket]))
  expect(requester.customAttributes).toEqual({ form: 'answer' })
})

it('protects a pending teammate value from classification before the walk', async () => {
  const { conversationId, link, chat } = await seed(stored, {})
  await link()
  const written = await testDb.transaction((tx) =>
    applyAiClassification(conversationId, 'tier', 'guess', { tx, actor: { type: 'service' } })
  )
  expect(written).toBe(false)
  expect(await chatRow(conversationId)).toMatchObject({
    customAttributes: { tier: old },
    updatedAt: chat.updatedAt,
  })
  expect(await changes(conversationId)).toHaveLength(0)
})

it('checks customer precedence against the newer ticket value before the walk', async () => {
  const { ticketId, conversationId, link } = await seed(
    { tier: recent },
    { tier: { ...old, src: 'ai' } }
  )
  await link()
  await expect(
    setConversationAttribute({ conversationId }, 'tier', 'replacement', 'customer')
  ).rejects.toMatchObject({ code: 'ATTRIBUTE_LOCKED' })
  expect((await getTicketForActor(ticketId, member)).customAttributes).toEqual({ tier: recent })
  expect(await changes(conversationId)).toHaveLength(0)
})

it('merges siblings before a ticket clear and respects it on reads, writes and replay', async () => {
  const { ticketId, conversationId, link } = await seed({ tier: old, absent: recent }, {})
  await link()
  const saved = await setConversationAttribute({ ticketId }, 'tier', null, 'teammate', member)
  expect(saved).toEqual({ absent: recent })
  expect((await getTicketForActor(ticketId, member)).customAttributes).toEqual(saved)
  await setConversationAttribute({ conversationId }, 'equal', 'other', 'workflow')
  await testDb.transaction((tx) =>
    findBackfill('pair-attributes')!.step(tx, { fromId: null, toId: toUuid(ticketId) })
  )
  expect((await chatRow(conversationId))?.customAttributes).toEqual({
    absent: recent,
    equal: expect.objectContaining({ v: 'other' }),
  })
  expect(await changes(conversationId)).toHaveLength(1)
})

it('merges pending values on a workflow edit without emitting changes', async () => {
  const { conversationId, link } = await seed(stored, {})
  await link()
  await setConversationAttribute({ conversationId }, 'equal', 'other', 'workflow')
  expect((await chatRow(conversationId))?.customAttributes.tier).toEqual(old)
  expect(await changes(conversationId)).toHaveLength(0)
})

it('preserves a clear when the walk finishes before the writer locks the conversation', async () => {
  const { ticketId, conversationId, link } = await seed(stored, {})
  await link()
  const check = vi
    .spyOn(pairAttributes, 'pairAttributesPending')
    .mockImplementationOnce(async (tx) => {
      const pending = await pairAttributesPending(tx)
      await testDb.transaction((batch) =>
        findBackfill('pair-attributes')!.step(batch, { fromId: null, toId: toUuid(ticketId) })
      )
      await kvSet(walkKeys('pair-attributes').done, { at: new Date().toISOString() }, 60)
      await setConversationAttribute({ conversationId }, 'tier', null, 'workflow')
      return pending
    })
  try {
    await setConversationAttribute({ conversationId }, 'equal', 'other', 'workflow')
  } finally {
    check.mockRestore()
  }
  expect((await chatRow(conversationId))?.customAttributes).toEqual({
    equal: expect.objectContaining({ v: 'other' }),
  })
})

it('skips a late batch after the walk finishes and a value is cleared', async () => {
  const { ticketId, conversationId, link } = await seed(stored, { tier: old })
  await link()
  await kvSet(walkKeys('pair-attributes').done, { at: new Date().toISOString() }, 60)
  await setConversationAttribute({ conversationId }, 'tier', null, 'workflow')
  await testDb.transaction((tx) =>
    findBackfill('pair-attributes')!.step(tx, { fromId: null, toId: toUuid(ticketId) })
  )
  expect((await chatRow(conversationId))?.customAttributes).toEqual({})
})

it('stops consulting ticket values once the walk finishes', async () => {
  const { ticketId, conversationId, link } = await seed(stored, {})
  await link()
  await kvSet(walkKeys('pair-attributes').done, { at: new Date().toISOString() }, 60)
  queries.length = 0
  await setConversationAttribute({ conversationId }, 'equal', 'other', 'workflow')
  expect(queries.filter((q) => q.includes('kv_store'))).toHaveLength(1)
  const lookups = queries.filter((q) => q.includes('ticket_conversations'))
  expect(lookups.length).toBeGreaterThan(0)
  expect(lookups.join(' ')).not.toContain('custom_attributes')
  expect((await getTicketForActor(ticketId, member)).customAttributes).not.toHaveProperty('tier')
})

it.each(['edit', null])(
  'refuses a local workspace write of %s over a ticket field after deletion',
  async (value) => {
    const { ticketId, conversationId, link } = await seed()
    await link()
    await testDb.delete(conversations).where(eq(conversations.id, conversationId))
    await expect(
      setConversationAttribute({ ticketId }, 'form', value, 'teammate', member)
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringMatching(/ticket field/i),
    })
    expect((await getTicketForActor(ticketId, member)).customAttributes).toEqual(stored)
  }
)

it('offers only unpaired bare values outside the ticket form to the workspace editor', async () => {
  const { ticketId, link } = await seed({ bare: 'legacy', form: 'answer', tier: old })
  expect((await getTicketForActor(ticketId, member)).legacyAttributeKeys).toEqual(['bare'])
  await link()
  expect((await getTicketForActor(ticketId, member)).legacyAttributeKeys).toBeUndefined()
})

it('reserves an unanswered ticket field but still permits edits to other bare keys', async () => {
  const { ticketId } = await seed({ bare: 'legacy' })
  const saved = await setConversationAttribute(
    { ticketId },
    'bare',
    'replacement',
    'teammate',
    member
  )
  expect(saved.bare).toMatchObject({ v: 'replacement' })
  await expect(
    setConversationAttribute({ ticketId }, 'form', 'edit', 'teammate', member)
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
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
  expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
    { changes: { 'workspace.tier': { from: 'second', to: 'edited' } } },
    { changes: { 'workspace.tier': { from: 'edited', to: 'again' } } },
    { changes: { 'workspace.tier': { from: 'again', to: null } } },
  ])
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
  expect(await updates(ticketId)).toMatchObject([
    {
      actorType: 'service',
      actorId: auth.principalId,
      payload: {
        changedBy: { source: 'api', principalId: auth.principalId },
        changes: { 'workspace.form': { from: 'second', to: 'edit' } },
      },
    },
  ])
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
    expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
      { changes: { 'workspace.tier': { from: 'first', to: 'local' } } },
    ])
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
  expect(await updates(ticketId)).toEqual([])
})

it('includes a link made by an old server during the upgrade', async () => {
  const { ticketId, conversationId } = await seed(stored, {})
  await testDb
    .insert(ticketConversations)
    .values({ ticketId, conversationId, ticketType: 'customer' })
  await testDb.transaction((tx) =>
    findBackfill('pair-attributes')!.step(tx, { fromId: null, toId: toUuid(ticketId) })
  )
  expect((await chatRow(conversationId))?.customAttributes).toEqual({ tier: old })
})

it('copies live pairs in batches twice without touching timestamps, tickets or events', async () => {
  const pair = await seed(source, destination)
  const deleted = await seed(source, {})
  const standalone = await seed(source, {})
  const internal = await seed(source, {}, 'back_office')
  const tracker = await seed(source, {}, 'tracker')
  const cleared = await seed({ tier: old }, { tier: recent })
  const malformed = await seed(source, {})
  const linked = [pair, deleted, internal, tracker, cleared, malformed]
  for (const item of linked) await item.link()
  await testDb
    .update(conversations)
    .set({ customAttributes: sql`'null'::jsonb` })
    .where(eq(conversations.id, malformed.conversationId))
  await testDb
    .update(tickets)
    .set({ deletedAt: new Date() })
    .where(eq(tickets.id, deleted.ticketId))
  const migration = findBackfill('pair-attributes')
  await setConversationAttribute(
    { conversationId: cleared.conversationId },
    'tier',
    null,
    'teammate'
  )
  for (let run = 0; run < 2; run++) {
    const ids = [...linked, standalone].map((item) => toUuid(item.ticketId)).sort()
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
    expect(await updates(pair.ticketId)).toEqual([])
    for (const item of [deleted, standalone, internal, tracker, cleared]) {
      expect((await chatRow(item.conversationId))?.customAttributes).toEqual({})
    }
  }
})

it('does not let a value dated in the future replace the conversation value', () => {
  const future = { v: 'forged', src: 'workflow', at: '9999-01-01T00:00:00Z' }
  expect(attributePatch({ tier: future }, { tier: old }, new Set(['tier']))).toEqual({})
  expect(attributePatch({ tier: recent }, { tier: old }, new Set(['tier']))).toEqual({
    tier: recent,
  })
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
  expect((await updates(ticketId))[0]).toMatchObject({
    actorType: 'service',
    actorId: api.auth.principalId,
    payload: { changedBy: { source: 'api' } },
  })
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
  expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
    { changes: { 'ticket_type.checked': { from: null, to: false } } },
    { changes: { 'ticket_type.checked': { from: false, to: null } } },
  ])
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

const browser = {
  key: 'browser',
  label: 'Browser',
  type: 'select',
  required: true,
  visibleToCustomer: true,
  order: 0,
} as const
async function changeOptions(options: string[], optionRenames?: { from: string; to: string }[]) {
  const { editTicketType } = await import('../../api/ticket-options-contract')
  const { updateType } = await import('../../api/ticket-options')
  return updateType(
    typeId!,
    editTicketType.parse({
      intakeVisible: true,
      fields: [
        { ...browser, options, optionRenames },
        { ...browser, key: 'private', visibleToCustomer: false, options: ['Secret'] },
      ],
    })
  )
}

it('resolves old names on intake, agent, requester and REST reads and writes, keeping history', async () => {
  const { resolveIntakeCreate, ticketTypeToIntakeDTO } =
    await import('../ticket-type-intake.service')
  const { getTicketType } = await import('../ticket-type.service')
  const { ticketId } = await seed({ browser: 'One', private: 'Secret' })
  const api = fields(ticketId)
  await changeOptions(['New', 'Two'], [{ from: 'One', to: 'New' }])
  await changeOptions(['Latest', 'Two'], [{ from: 'New', to: 'Latest' }])
  const type = await getTicketType(typeId!)
  expect.soft(type.fields[0]).toEqual({
    ...browser,
    options: ['Latest', 'Two'],
    optionAliases: { One: 'Latest', New: 'Latest' },
  })
  expect(ticketTypeToIntakeDTO(type).fields.map((f) => f.key)).toEqual(['browser'])
  expect.soft((await api.customer()).customAttributes).toEqual({ browser: 'Latest' })
  expect
    .soft((await getTicketForActor(ticketId, member))?.fieldValues)
    .toMatchObject({ browser: 'Latest' })
  expect.soft(await (await api.read()).json()).toMatchObject({
    data: { fieldValues: { browser: 'Latest' }, customAttributes: { browser: 'Latest' } },
  })
  expect((await api.row()).customAttributes).toMatchObject({ browser: 'One' })
  expect((await api.edit('browser', 'Two')).status).toBe(200)
  for (const value of ['One', 'New', 'Latest']) {
    expect(await resolveIntakeCreate(typeId!, { browser: value, private: 'Secret' })).toMatchObject(
      { customAttributes: { browser: 'Latest' } }
    )
    expect((await api.edit('browser', value)).status).toBe(200)
    expect((await api.row()).customAttributes).toMatchObject({ browser: 'Latest' })
  }
  await changeOptions(['One', 'Two'], [{ from: 'Latest', to: 'One' }])
  expect((await getTicketType(typeId!)).fields[0]).toMatchObject({
    optionAliases: { New: 'One', Latest: 'One' },
  })
  expect((await api.customer()).customAttributes).toEqual({ browser: 'One' })
  expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
    { changes: { 'ticket_type.browser': { from: { name: 'Latest' }, to: { name: 'Two' } } } },
    { changes: { 'ticket_type.browser': { from: { name: 'Two' }, to: { name: 'Latest' } } } },
  ])
  expect((await api.history()).map((row) => row.metadata)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ from: 'Latest', to: 'Two' }),
      expect.objectContaining({ from: 'Two', to: 'Latest' }),
    ])
  )
  expect(await api.history()).toHaveLength(2)
})

it('stores the current name on an explicit write of the same choice without recording a change', async () => {
  const { ticketId } = await seed({ browser: 'One' })
  const api = fields(ticketId)
  await changeOptions(['New', 'Two'], [{ from: 'One', to: 'New' }])
  expect((await api.edit('browser', 'One')).status).toBe(200)
  expect((await api.row()).customAttributes).toEqual({ browser: 'New' })
  expect(await updates(ticketId)).toEqual([])
  expect(await api.history()).toEqual([])
})

it('refuses to give the name of a removed choice to another choice', async () => {
  await changeOptions(['New', 'Two'], [{ from: 'One', to: 'New' }])
  await changeOptions(['Two'])
  await expect(changeOptions(['New'], [{ from: 'Two', to: 'New' }])).rejects.toThrow(
    'already in use'
  )
})

it('preserves aliases on list-only updates, with no inferred rename', async () => {
  await changeOptions(['New', 'Two'], [{ from: 'One', to: 'New' }])
  const result = await changeOptions(['New', 'Three'])
  expect(result.fields[0]).toEqual({
    ...browser,
    options: ['New', 'Three'],
    optionAliases: { One: 'New' },
  })
  const { ticketId } = await seed({ browser: 'Two' })
  expect((await fields(ticketId).customer()).customAttributes).toEqual({ browser: 'Two' })
})

it.each([true, false])('returns current names on workspace edits (paired %s)', async (paired) => {
  const { ticketId, link } = await seed({ browser: 'One' })
  if (paired) await link()
  await changeOptions(['New', 'Two'], [{ from: 'One', to: 'New' }])
  expect(
    await setConversationAttribute({ ticketId }, 'tier', 'updated', 'teammate', member)
  ).toMatchObject({ browser: 'New' })
  expect((await fields(ticketId).row()).customAttributes).toMatchObject({ browser: 'One' })
})

it('snapshots only the edited internal answer for the webhook and queues delivery', async () => {
  const { ticket, ticketId } = await seed({ count: 0, form: 'unrelated' })
  await setTicketFieldValue(ticketId, 'count', 3, member)
  const rows = await updates(ticketId)
  expect(rows).toHaveLength(1)
  const event = toLegacyEvent(hydrateEvent(rows[0]))
  expect(webhookEventData(event)).toEqual({
    ticket: { id: ticketId, number: ticket.number, type: 'customer', ticketTypeId: typeId },
    changedBy: { source: 'teammate', principalId: member.principalId },
    changes: {
      'ticket_type.count': {
        source: 'ticket_type',
        key: 'count',
        label: 'Count',
        type: 'number',
        from: 0,
        to: 3,
      },
    },
  })
  expect(event.timestamp).toBe((await fields(ticketId).row()).updatedAt.toISOString())
  expect(
    await testDb
      .select()
      .from(jobQueue)
      .where(
        and(
          eq(jobQueue.queue, 'event-dispatch'),
          sql`${jobQueue.payload}->>'eventId' = ${event.id}`
        )
      )
  ).toHaveLength(1)
})

it('compares normalized days and option sets while preserving the labels at the edit', async () => {
  const options = [
    { id: 'x', label: 'First' },
    { id: 'y', label: 'Second' },
  ]
  await testDb.insert(conversationAttributeDefinitions).values([
    { key: 'due', label: 'Due', fieldType: 'date' },
    { key: 'area', label: 'Area', fieldType: 'select', options },
    { key: 'areas', label: 'Areas', fieldType: 'multi_select', options },
  ])
  const { ticketId, conversationId, link } = await seed(
    { day: '2026-01-01' },
    {
      due: { ...old, v: '2026-01-01T23:00:00-05:00' },
      area: { ...old, v: 'x' },
      areas: { ...old, v: ['y'] },
    }
  )
  await link()
  await kvSet(walkKeys('pair-attributes').done, { at: new Date().toISOString() }, 60)
  const write = (key: string, value: unknown) =>
    setConversationAttribute({ conversationId }, key, value, 'teammate', admin)
  await write('due', '2026-01-01')
  await write('due', '2026-01-02T23:00:00-05:00')
  await write('area', 'y')
  await write('areas', ['x', 'y'])
  await write('areas', ['y', 'x', 'y'])
  await setTicketFieldValue(ticketId, 'day', '2026-01-02', member)
  await testDb
    .update(conversationAttributeDefinitions)
    .set({ options: [{ id: 'y', label: 'Renamed' }] })
    .where(eq(conversationAttributeDefinitions.key, 'area'))
  const x = { id: 'x', name: 'First' },
    y = { id: 'y', name: 'Second' }
  expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
    { changes: { 'workspace.due': { from: '2026-01-01', to: '2026-01-02' } } },
    { changes: { 'workspace.area': { from: x, to: y } } },
    { changes: { 'workspace.areas': { from: [y], to: [x, y] } } },
    { changes: { 'ticket_type.day': { from: '2026-01-01', to: '2026-01-02' } } },
  ])
  expect(await changes(conversationId)).toHaveLength(5)
})

it('records macro, classification, collection and workflow writes once each on the pair', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  await applyAction(
    { type: 'set_attribute', key: 'tier', value: 'one' },
    { conversationId, actor: admin }
  )
  await testDb.transaction((tx) =>
    applyAiClassification(conversationId, 'equal', 'guess', { tx, actor: { type: 'service' } })
  )
  await setConversationAttribute({ conversationId }, 'equal', 'answer', 'customer')
  const workflowId = createId('workflow')
  const run = { principalId: null, workflowId }
  for (const value of ['two', ' two '])
    await setConversationAttribute({ conversationId }, 'tier', value, 'workflow', undefined, run)
  // A macro applied with an API key runs as a service, but is no workflow.
  await applyAction(
    { type: 'set_attribute', key: 'tier', value: 'three' },
    { conversationId, actor: { ...admin, principalType: 'service' } }
  )
  expect((await updates(ticketId)).map((e) => e.payload)).toMatchObject([
    {
      changedBy: { source: 'teammate', principalId: admin.principalId },
      changes: { 'workspace.tier': { from: null, to: 'one' } },
    },
    { changedBy: { source: 'ai' }, changes: { 'workspace.equal': { from: null, to: 'guess' } } },
    {
      changedBy: { source: 'customer', principalId: admin.principalId },
      changes: { 'workspace.equal': { from: 'guess', to: 'answer' } },
    },
    {
      changedBy: { source: 'workflow', workflowId },
      changes: { 'workspace.tier': { from: 'one', to: 'two' } },
    },
    {
      changedBy: { source: 'api', principalId: admin.principalId },
      changes: { 'workspace.tier': { from: 'two', to: 'three' } },
    },
  ])
  expect(await changes(conversationId)).toHaveLength(3)
})

it('rolls ticket and conversation events back with a failed classification', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  await expect(
    testDb.transaction(async (tx) => {
      await applyAiClassification(conversationId, 'tier', 'guess', {
        tx,
        actor: { type: 'service' },
      })
      expect(await tx.select().from(events).where(eq(events.entityId, ticketId))).toHaveLength(1)
      throw new Error('abort classification')
    })
  ).rejects.toThrow('abort classification')
  expect(await updates(ticketId)).toEqual([])
  expect(await changes(conversationId)).toEqual([])
  expect((await chatRow(conversationId))?.customAttributes).toEqual({})
})

const makeRule = async (ticketField: string, key: string, value: string, filter = false) => {
  const wf = await createWorkflow({
    name: 'Change field',
    class: 'background',
    triggerType: 'ticket.updated',
    triggerSettings: {
      ticketField,
      ...(filter ? { audience: { field: 'ticket.new_value', op: 'eq', value: 'first' } } : {}),
    },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'write', type: 'action', action: { type: 'set_attribute', key, value } },
      ],
      edges: [{ from: 'start', to: 'write' }],
    },
  })
  await testDb.update(workflows).set({ status: 'live' }).where(eq(workflows.id, wf.id))
  return wf.id
}

async function dispatchUpdate(ticketId: Ticket['id'], index: number) {
  const row = (await updates(ticketId))[index]
  expect(row).toBeDefined()
  const event = toLegacyEvent(hydrateEvent(row), 'workflow')
  const job = await enqueueJob({ queue: 'workflow-dispatch', payload: { event }, maxAttempts: 3 })
  await runWorkflowDispatch((await claimById(job.jobId, 30000))!)
  return row
}

it('matches the original new value and ticket type and skips standalone tickets', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  const dispatch = (index: number) => dispatchUpdate(ticketId, index)
  const expected = await makeRule('ticket_type.' + typeId + '.form', 'form', 'next', true)
  await makeRule('ticket_type.' + createId('ticket_type') + '.form', 'equal', 'wrong')
  await setTicketFieldValue(ticketId, 'form', 'first', admin)
  const runs = () =>
    testDb.select().from(workflowRuns).where(eq(workflowRuns.conversationId, conversationId))
  await dispatch(0)
  expect(await runs()).toEqual([])
  await link()
  await setTicketFieldValue(ticketId, 'form', 'again', admin)
  await setTicketFieldValue(ticketId, 'form', 'first', admin)
  await setTicketFieldValue(ticketId, 'form', 'later', admin)
  const parent = await dispatch(2)
  await dispatch(3)
  expect(await runs()).toMatchObject([{ workflowId: expected, state: 'done' }])
  const child = await dispatch(4)
  expect(child.context).toMatchObject({ depth: 1, causationId: parent.eventId })
  expect(child.payload).toMatchObject({ changedBy: { source: 'workflow', workflowId: expected } })
  expect(await runs()).toHaveLength(1)
  expect(await changes(conversationId)).toEqual([])
})

it.each(['tier', 'equal'])('blocks a workflow from restarting itself via %s', async (key) => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  const first = await makeRule('workspace.tier', key, 'next')
  if (key === 'equal') await makeRule('workspace.equal', 'tier', 'loop')
  await setConversationAttribute({ conversationId }, 'tier', 'start', 'teammate', admin)
  await dispatchUpdate(ticketId, 0)
  await dispatchUpdate(ticketId, 1)
  expect(
    await testDb.select().from(workflowRuns).where(eq(workflowRuns.conversationId, conversationId))
  ).toMatchObject([{ workflowId: first, state: 'done' }])
  expect(await updates(ticketId)).toHaveLength(2)
  expect(await changes(conversationId)).toHaveLength(1)
})

it('creates a ticket with values without emitting a field edit', async () => {
  const { createTicketCore } = await import('../ticket-intake.service')
  await testDb
    .update(ticketStatuses)
    .set({ isDefault: true })
    .where(eq(ticketStatuses.id, statusId))
  const created = await createTicketCore(
    { title: 'Request', ticketTypeId: typeId, customAttributes: stored },
    admin
  )
  await expect
    .poll(async () =>
      (await testDb.select().from(events).where(eq(events.entityId, created.id))).map((e) => e.type)
    )
    .toEqual(['ticket.created'])
})

it('emits once for an assistant tool edit and ignores a repeated answer', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  await setConversationAttribute({ conversationId }, 'tier', 'one', 'ai')
  await setConversationAttribute({ conversationId }, 'tier', 'one', 'ai')
  expect(await updates(ticketId)).toMatchObject([
    {
      actorType: 'service',
      payload: {
        changedBy: { source: 'ai' },
        changes: { 'workspace.tier': { from: null, to: 'one' } },
      },
    },
  ])
  await expect.poll(async () => (await changes(conversationId)).length).toBe(2)
})

it('uses the workspace option name when the writer takes the lock', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  await testDb.insert(conversationAttributeDefinitions).values({
    key: 'region',
    label: 'Region',
    fieldType: 'select',
    options: [{ id: 'n', label: 'North' }],
  })
  const rename = vi
    .spyOn(pairAttributes, 'pairAttributesPending')
    .mockImplementationOnce(async (tx) => {
      await testDb
        .update(conversationAttributeDefinitions)
        .set({ options: [{ id: 'n', label: 'Northern' }] })
        .where(eq(conversationAttributeDefinitions.key, 'region'))
      return pairAttributesPending(tx)
    })
  try {
    await setConversationAttribute({ conversationId }, 'region', 'n', 'teammate', admin)
  } finally {
    rename.mockRestore()
  }
  expect(await updates(ticketId)).toMatchObject([
    { payload: { changes: { 'workspace.region': { to: { id: 'n', name: 'Northern' } } } } },
  ])
})

it('shows a workspace value set on a lone ticket in other open inboxes', async () => {
  const { ticketId } = await seed()
  await setConversationAttribute({ ticketId }, 'tier', 'live', 'teammate', member)
  expect(publishTicketEvent).toHaveBeenCalledExactlyOnceWith(
    ticketId,
    expect.objectContaining({
      kind: 'ticket_updated',
      ticket: expect.objectContaining({
        customAttributes: expect.objectContaining({ tier: expect.objectContaining({ v: 'live' }) }),
      }),
    }),
    expect.anything()
  )
})

it('does not bring a deleted ticket back to open inboxes', async () => {
  const { ticketId } = await seed()
  await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, ticketId))
  await setConversationAttribute({ ticketId }, 'tier', 'late', 'teammate', member).catch(() => {})
  expect(publishTicketEvent).not.toHaveBeenCalled()
})

it('keeps the cause and stops a Set field ticket update from triggering itself', async () => {
  const { ticketId, conversationId, link } = await seed({}, {})
  await link()
  const field = `ticket_type.${typeId}.form`
  const wf = await createWorkflow({
    name: 'Set a field',
    class: 'background',
    triggerType: 'ticket.updated',
    triggerSettings: { ticketField: field },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'write',
          type: 'action',
          action: { type: 'set_field', field, value: { kind: 'fixed', value: 'changed' } },
        },
      ],
      edges: [{ from: 'start', to: 'write' }],
    },
  })
  await testDb.update(workflows).set({ status: 'live' }).where(eq(workflows.id, wf.id))
  await setTicketFieldValue(ticketId, 'form', 'first', admin)
  const parent = await dispatchUpdate(ticketId, 0)
  const child = await dispatchUpdate(ticketId, 1)
  expect(child.context).toMatchObject({ depth: 1, causationId: parent.eventId })
  expect(child.payload).toMatchObject({ changedBy: { source: 'workflow', workflowId: wf.id } })
  expect(await updates(ticketId)).toHaveLength(2)
  expect(
    await testDb.select().from(workflowRuns).where(eq(workflowRuns.conversationId, conversationId))
  ).toMatchObject([{ workflowId: wf.id, state: 'done' }])
})

it('copies the winning workspace answer while the pair backfill is pending', async () => {
  const { conversationId, ticketId, link } = await seed({ tier: recent }, { tier: old })
  await link()
  await applyAction(
    {
      type: 'set_field',
      field: 'workspace.equal',
      value: { kind: 'copy', field: 'workspace.tier' },
    },
    {
      conversationId,
      workflowId: createId('workflow'),
      actor: { ...admin, principalType: 'service' },
    }
  )
  expect((await chatRow(conversationId))?.customAttributes).toMatchObject({
    equal: { v: recent.v, src: 'workflow' },
  })
  expect(await updates(ticketId)).toHaveLength(1)
})

it('finds dates after macro, REST, intake, conversion, link, import and pair copy without relying on edit events', async () => {
  const { createTicketCore } = await import('../ticket-intake.service')
  const { setWorkflowStatus } = await import('../../workflows/workflow.service')
  const { runDateSweep } = await import('../../workflows/workflow-date-sweep')
  await testDb
    .update(ticketStatuses)
    .set({ isDefault: true })
    .where(eq(ticketStatuses.id, statusId))
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'due', label: 'Due', fieldType: 'date' })
  const day = '2031-02-01'
  const due = { v: day, src: 'teammate', at: '2030-12-31T09:00:00Z' }
  const rule = async (dateField: string) => {
    const [row] = await testDb
      .insert(workflows)
      .values({
        name: 'Reminder',
        class: 'background',
        triggerType: 'date.reached',
        triggerSettings: { dateField },
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      .returning()
    await setWorkflowStatus(row.id, 'live')
    return async () =>
      (await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, row.id))).map(
        (r) => r.conversationId
      )
  }
  const workspace = await rule('workspace.due')
  const formRuns = await rule('ticket_type.' + typeId + '.day')
  const macro = await seed({}, {})
  await macro.link()
  await applyAction(
    { type: 'set_attribute', key: 'due', value: day },
    { conversationId: macro.conversationId, actor: admin }
  )
  expect((await fields(macro.ticketId).edit('day', day)).status).toBe(200)
  const intake = await createTicketCore(
    {
      title: 'Intake',
      ticketTypeId: typeId,
      requesterPrincipalId: admin.principalId,
      withBackingConversation: true,
      customAttributes: { day },
    },
    admin
  )
  const [pair] = await testDb
    .select()
    .from(ticketConversations)
    .where(eq(ticketConversations.ticketId, intake.id))
  const converted = await seed({}, { due: day })
  await applyAction(
    { type: 'convert_to_ticket', ticketTypeId: typeId! },
    { conversationId: converted.conversationId, actor: admin }
  )
  const linked = await seed({ due }, {})
  await linkTicketToConversation(linked.ticketId, linked.conversationId, admin)
  const copied = await seed({ due }, {})
  await copied.link()
  await testDb.transaction((tx) =>
    findBackfill('pair-attributes')!.step(tx, { fromId: null, toId: toUuid(copied.ticketId) })
  )
  const imported = await seed({ day }, { due: day })
  await imported.link()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(day + 'T09:00Z') })
  try {
    await runDateSweep()
    await runDateSweep()
    expect((await workspace()).sort()).toEqual(
      [macro, converted, linked, copied, imported].map((p) => p.conversationId).sort()
    )
    expect((await formRuns()).sort()).toEqual(
      [pair.conversationId, macro.conversationId, imported.conversationId].sort()
    )
  } finally {
    vi.useRealTimers()
  }
})
