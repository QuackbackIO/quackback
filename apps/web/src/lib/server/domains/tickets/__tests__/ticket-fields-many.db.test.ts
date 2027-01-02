/**
 * Fields set on many tickets at once, and fields sent when a ticket is created
 * through the REST API, against a real database.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type TicketId, type TicketTypeId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversationAttributeDefinitions,
  conversations,
  eq,
  events,
  principal,
  settings,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
} from '@/lib/server/db'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'
import { personalContext } from '../../api/__tests__/personal-context'
import { requestAs } from '../../api/__tests__/route-fixture'
import { Route as ticketsRoute } from '@/routes/api/v1/tickets/index'
import { Route as bulkRoute } from '@/routes/api/v1/tickets/bulk'
import { Route as ticketAttributesRoute } from '@/routes/api/v1/tickets/$ticketId.attributes'
import { Route as attributesRoute } from '@/routes/api/v1/conversation-attributes/index'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { TicketFormField } from '@/lib/shared/tickets'
import type { BulkTicketAction } from '../ticket.types'
import { bulkUpdateTickets, getTicketForActor } from '../ticket.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/realtime/conversation-channels', async (original) => ({
  ...(await original<typeof import('@/lib/server/realtime/conversation-channels')>()),
  publishTicketEvent: vi.fn(),
}))

const fixture = await createDbTestFixture()
let admin: Actor
let member: Actor
let bug: TicketTypeId
let task: TicketTypeId

const field = (key: string, patch: Partial<TicketFormField> = {}): TicketFormField => ({
  key,
  label: key,
  type: 'text',
  required: false,
  visibleToCustomer: false,
  order: 0,
  ...patch,
})

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.mocked(publishTicketEvent).mockClear()
  await testDb
    .insert(settings)
    .values({ name: 'Test', slug: createId('workspace'), createdAt: new Date() })
  const [owner, teammate] = await testDb
    .insert(principal)
    .values([
      { type: 'user', role: 'admin', createdAt: new Date() },
      { type: 'user', role: 'member', createdAt: new Date() },
    ])
    .returning()
  admin = {
    principalId: owner!.id,
    role: 'admin',
    principalType: 'user',
    permissions: resolveActorPermissions('admin'),
    segmentIds: new Set(),
  }
  member = {
    principalId: teammate!.id,
    role: 'member',
    principalType: 'user',
    permissions: new Set(['ticket.view', 'ticket.set_status']),
    segmentIds: new Set(),
  }
  await testDb.update(ticketStatuses).set({ isDefault: false })
  await testDb
    .insert(ticketStatuses)
    .values({ name: 'New', slug: createId('ticket_status'), isDefault: true })
  const [bugType, taskType] = await testDb
    .insert(ticketTypes)
    .values([
      {
        name: 'Bug',
        slug: createId('ticket_type'),
        category: 'customer',
        fields: [
          field('severity', { type: 'select', options: ['Low', 'High'], required: true }),
          field('due', { type: 'date' }),
          field('call', { type: 'date_time' }),
          field('note'),
          field('old', { archivedAt: '2026-01-01T00:00:00.000Z' }),
        ],
      },
      {
        name: 'Task',
        slug: createId('ticket_type'),
        category: 'back_office',
        fields: [field('effort', { type: 'number' })],
      },
    ])
    .returning()
  bug = bugType!.id
  task = taskType!.id
  await testDb.insert(conversationAttributeDefinitions).values([
    { key: 'deadline', label: 'Deadline', fieldType: 'date' },
    {
      key: 'areas',
      label: 'Areas',
      fieldType: 'multi_select',
      options: [
        { id: 'web', label: 'Web' },
        { id: 'app', label: 'App' },
      ],
    },
  ])
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function seed(
  ticketTypeId: TicketTypeId,
  customAttributes: Record<string, unknown> = {},
  assigneePrincipalId = member.principalId
) {
  const [status] = await testDb
    .select()
    .from(ticketStatuses)
    .where(eq(ticketStatuses.isDefault, true))
  const [ticket] = await testDb
    .insert(tickets)
    .values({
      type: ticketTypeId === task ? 'back_office' : 'customer',
      ticketTypeId,
      statusId: status!.id,
      title: 'Request',
      assigneePrincipalId,
      customAttributes,
    })
    .returning()
  return ticket!.id
}

async function pair(ticketId: TicketId, customAttributes: Record<string, unknown> = {}) {
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: admin.principalId!, channel: 'messenger', customAttributes })
    .returning()
  await testDb
    .insert(ticketConversations)
    .values({ ticketId, conversationId: chat!.id, ticketType: 'customer' })
  return chat!.id
}

/** A personal key of this teammate. */
function keyOf({ principalId }: Actor, ...permissions: PermissionKey[]) {
  const context = personalContext(['read:chat', 'write:chat'], ...permissions)
  const apiKey = { ...context.apiKey, principalId: principalId! }
  return { ...context, apiKey, principalId: principalId!, scopePrincipalId: principalId! }
}

const sent = (entityId: string, type = 'ticket.updated') =>
  testDb
    .select()
    .from(events)
    .where(and(eq(events.entityId, entityId), eq(events.type, type)))

const setField = (key: string, value: unknown) =>
  ({ type: 'set_field', kind: 'field', key, value }) as BulkTicketAction
const setAttribute = (key: string, value: unknown) =>
  ({ type: 'set_field', key, value }) as BulkTicketAction

describe('one field on many tickets', () => {
  it('sets and clears a type field, with one event for each ticket that changed', async () => {
    const a = await seed(bug)
    const b = await seed(bug, { due: '2027-01-01' })
    expect(await bulkUpdateTickets([a, b], setField('due', '2027-02-01'), member)).toEqual({
      succeeded: [a, b],
      failed: [],
    })
    for (const id of [a, b]) {
      expect((await getTicketForActor(id, member)).fieldValues).toEqual({ due: '2027-02-01' })
      expect(await sent(id)).toHaveLength(1)
    }
    await bulkUpdateTickets([a, b], setField('due', null), member)
    for (const id of [a, b]) {
      expect((await getTicketForActor(id, member)).fieldValues).toEqual({})
      expect(await sent(id)).toHaveLength(2)
    }
  })

  it('sets a shared attribute on tickets of different types and on both sides of a pair', async () => {
    const lone = await seed(task)
    const paired = await seed(bug)
    const chat = await pair(paired)
    const ids = [lone, paired]
    const result = await bulkUpdateTickets(ids, setAttribute('deadline', '2027-02-01'), member)
    expect(result).toEqual({ succeeded: ids, failed: [] })
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, chat))
    expect(row!.customAttributes).toMatchObject({ deadline: { v: '2027-02-01', src: 'teammate' } })
    for (const id of ids) {
      expect((await getTicketForActor(id, member)).customAttributes).toMatchObject({
        deadline: { v: '2027-02-01', src: 'teammate' },
      })
      expect(await sent(id)).toHaveLength(1)
    }
    await bulkUpdateTickets(ids, setAttribute('deadline', null), member)
    for (const id of ids) {
      expect((await getTicketForActor(id, member)).customAttributes).toEqual({})
    }
  })

  it('saves a date and time in UTC and names it so in the event', async () => {
    const id = await seed(bug)
    const chat = await pair(id)
    const moment = '2027-02-01T08:00:00.000Z'
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'visit', label: 'Visit', fieldType: 'date_time' })
    for (const set of [setField.bind(null, 'call'), setAttribute.bind(null, 'visit')]) {
      await bulkUpdateTickets([id], set('2027-02-01T09:00+01:00'), member)
      // The same moment written another way changes nothing.
      await bulkUpdateTickets([id], set('2027-02-01T03:00:00-05:00'), member)
    }
    expect(await getTicketForActor(id, member)).toMatchObject({
      fieldValues: { call: moment },
      customAttributes: { visit: { v: moment, src: 'teammate' } },
    })
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, chat))
    expect(row!.customAttributes).toMatchObject({ visit: { v: moment } })
    const changes = (await sent(id)).map((e) => Object.values((e.payload as never)['changes']))
    expect(changes.flat()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'call', type: 'date_time', from: null, to: moment }),
        expect.objectContaining({ key: 'visit', type: 'date_time', from: null, to: moment }),
      ])
    )
    expect(changes).toHaveLength(2)
  })

  it('leaves tickets that already hold the value alone', async () => {
    const at = '2026-01-01T00:00:00.000Z'
    const areas = { v: ['web', 'app'], src: 'teammate', at }
    const lone = await seed(bug, { note: 'same', areas })
    const paired = await seed(bug)
    const chat = await pair(paired, { areas })
    const rows = () => testDb.select().from(tickets).where(eq(tickets.id, lone))
    const [before] = await rows()
    await bulkUpdateTickets([lone], setField('note', 'same'), member)
    await bulkUpdateTickets([lone, paired], setAttribute('areas', ['app', 'web']), member)
    await bulkUpdateTickets([lone, paired], setAttribute('deadline', null), member)
    expect((await rows())[0]).toEqual(before)
    for (const id of [lone, paired]) expect(await sent(id)).toEqual([])
    expect(await sent(chat, 'conversation.attribute_changed')).toEqual([])
    expect(publishTicketEvent).not.toHaveBeenCalled()
  })

  it('shows on the ticket a value its conversation held without a source', async () => {
    const id = await seed(bug)
    await pair(id, { deadline: '2027-02-01' })
    await bulkUpdateTickets([id], setAttribute('deadline', '2027-02-01'), member)
    expect((await getTicketForActor(id, member)).customAttributes).toMatchObject({
      deadline: { v: '2027-02-01', src: 'teammate' },
    })
  })

  it('makes a value set by AI the teammate’s own when they choose the same one', async () => {
    const id = await seed(task, {
      deadline: { v: '2027-02-01', src: 'ai', at: '2026-01-01T00:00:00.000Z' },
    })
    await bulkUpdateTickets([id], setAttribute('deadline', '2027-02-01'), member)
    expect((await getTicketForActor(id, member)).customAttributes).toMatchObject({
      deadline: { v: '2027-02-01', src: 'teammate' },
    })
    expect(await sent(id)).toEqual([])
  })

  it('reports each ticket it could not change and still changes the rest', async () => {
    const good = await seed(bug)
    const otherType = await seed(task)
    const hidden = await seed(bug, {}, admin.principalId)
    const removed = await seed(bug)
    await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, removed))
    const ids = [otherType, hidden, removed, good]
    const byField = await bulkUpdateTickets(ids, setField('severity', 'High'), member)
    expect(byField.succeeded).toEqual([good])
    expect(byField.failed.map((f) => f.id)).toEqual([otherType, hidden, removed])
    const byAttribute = await bulkUpdateTickets(ids, setAttribute('deadline', '2027-02-01'), member)
    expect(byAttribute.succeeded).toEqual([otherType, good])
    expect(byAttribute.failed).toEqual(
      [hidden, removed].map((id) => ({ id, reason: 'Ticket not found' }))
    )
    const [row] = await testDb.select().from(tickets).where(eq(tickets.id, hidden))
    expect(row!.customAttributes).toEqual({})
  })

  it.each([
    ['a required field cleared', setField('severity', null)],
    ['an option that does not exist', setField('severity', 'Extreme')],
    ['an archived field', setField('old', 'text')],
    ['a date that does not exist', setField('due', '2027-02-31')],
    ['a time with no zone', setField('call', '2027-02-01T09:00')],
    ['a day where a time belongs', setField('call', '2027-02-01')],
    ['an unknown attribute', setAttribute('nothing', 'text')],
    ['an attribute date that is not one', setAttribute('deadline', 'soon')],
  ])('refuses %s', async (_name, action) => {
    const id = await seed(bug, { severity: 'Low' })
    const result = await bulkUpdateTickets([id], action, member)
    expect(result).toMatchObject({ succeeded: [], failed: [{ id }] })
    expect((await getTicketForActor(id, member)).customAttributes).toEqual({ severity: 'Low' })
  })

  it('changes nothing for someone who cannot set ticket status', async () => {
    const id = await seed(bug)
    const reader: Actor = { ...member, permissions: new Set(['ticket.view']) }
    for (const action of [setField('note', 'x'), setAttribute('deadline', '2027-02-01')]) {
      expect((await bulkUpdateTickets([id], action, reader)).failed).toHaveLength(1)
    }
    expect((await getTicketForActor(id, member)).customAttributes).toEqual({})
  })

  it('takes the same action through the REST API', async () => {
    const id = await seed(bug)
    const auth = (...permissions: PermissionKey[]) => keyOf(member, ...permissions)
    const body = {
      ticketIds: [id],
      action: { type: 'set_field', kind: 'field', key: 'note', value: 'From the API' },
    }
    const options = { method: 'POST' as const, path: 'tickets/bulk', body }
    const refused = await requestAs(bulkRoute, auth('ticket.view', 'ticket.assign'), options)
    expect(refused.status).toBe(403)
    const saved = await requestAs(bulkRoute, auth('ticket.view', 'ticket.set_status'), options)
    expect(await saved.json()).toMatchObject({ data: { succeeded: [id], complete: true } })
    expect((await getTicketForActor(id, member)).fieldValues).toEqual({ note: 'From the API' })
  })
})

describe('POST /tickets with fieldValues', () => {
  const create = async (body: Record<string, unknown>) => {
    const auth = keyOf(admin, 'ticket.create', 'ticket.view', 'ticket.view_all')
    const response = await requestAs(ticketsRoute, auth, {
      method: 'POST',
      path: 'tickets',
      body: { title: 'Filed by a script', ...body },
    })
    return { status: response.status, body: await response.json() }
  }
  const saved = () => testDb.select().from(tickets).where(eq(tickets.title, 'Filed by a script'))

  it('saves the answers with the ticket and returns them', async () => {
    const result = await create({
      ticketTypeId: bug,
      fieldValues: { severity: 'High', due: '2027-02-01', note: null },
    })
    expect(result.status).toBe(201)
    expect(result.body.data.fieldValues).toEqual({ severity: 'High', due: '2027-02-01' })
    expect((await saved())[0]!.customAttributes).toEqual({ severity: 'High', due: '2027-02-01' })
  })

  it.each([
    ['an unknown field', { severity: 'High', nothing: 'x' }, /nothing/],
    ['an archived field', { severity: 'High', old: 'x' }, /archived/],
    ['a wrong option', { severity: 'Extreme' }, /severity is not a valid option/],
    ['a wrong date', { severity: 'High', due: '2027-02-31' }, /due must be a valid date/],
    ['a number for text', { severity: 'High', note: 4 }, /note must be text/],
    ['a required field left out', { note: 'x' }, /severity is required/],
    ['no answers at all', {}, /severity is required/],
    ['a field named like an object method', { severity: 'High', toString: 'x' }, /toString/],
  ])('refuses %s and creates nothing', async (_name, fieldValues, message) => {
    const chats = (await testDb.select().from(conversations)).length
    const result = await create({
      ticketTypeId: bug,
      requesterPrincipalId: member.principalId,
      fieldValues,
    })
    expect(result.status).toBe(400)
    expect(result.body.error.message).toMatch(message)
    expect(await saved()).toEqual([])
    expect(await testDb.select().from(conversations)).toHaveLength(chats)
  })

  it('creates a date and time attribute and takes both kinds of value', async () => {
    const auth = keyOf(
      admin,
      'conversation.manage',
      'ticket.create',
      'ticket.view',
      'ticket.view_all',
      'ticket.set_status'
    )
    const call = async (route: typeof ticketsRoute, options: Parameters<typeof requestAs>[2]) => {
      const response = await requestAs(route as never, auth, options)
      return { status: response.status, body: await response.json() }
    }
    const made = await call(attributesRoute as never, {
      method: 'POST',
      path: 'conversation-attributes',
      body: { key: 'visit', label: 'Visit', fieldType: 'date_time' },
    })
    expect(made).toMatchObject({ status: 201, body: { data: { fieldType: 'date_time' } } })
    const ticket = await create({
      ticketTypeId: bug,
      fieldValues: { severity: 'Low', call: '2027-02-01T09:00+01:00' },
    })
    expect(ticket.body.data.fieldValues).toMatchObject({ call: '2027-02-01T08:00:00.000Z' })
    const { id } = ticket.body.data
    const patch = (value: unknown) =>
      call(
        ticketAttributesRoute as never,
        {
          method: 'PATCH',
          path: `tickets/${id}/attributes`,
          params: { ticketId: id },
          body: { key: 'visit', value },
        } as never
      )
    expect((await patch('2027-02-01T09:00')).status).toBe(400)
    expect((await patch('2027-02-01T09:00Z')).body.data.customAttributes).toMatchObject({
      visit: { v: '2027-02-01T09:00:00.000Z' },
    })
    expect(
      (await create({ ticketTypeId: bug, fieldValues: { severity: 'Low', call: '09:00' } })).status
    ).toBe(400)
  })

  it('needs a ticket type', async () => {
    const result = await create({ fieldValues: { note: 'x' } })
    expect(result.status).toBe(400)
    expect(result.body.error.message).toMatch(/ticketTypeId/)
    expect(await saved()).toEqual([])
  })

  it('keeps creating typed tickets for clients that send no answers', async () => {
    const result = await create({ ticketTypeId: bug })
    expect(result.status).toBe(201)
    expect(result.body.data.fieldValues).toEqual({})
  })

  it('writes no ticket when a later step of the create fails', async () => {
    const result = await create({
      ticketTypeId: bug,
      requesterPrincipalId: createId('principal'),
      fieldValues: { severity: 'High' },
    })
    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(await saved()).toEqual([])
  })
})
