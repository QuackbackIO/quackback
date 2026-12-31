import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import type {
  ConversationAttributeFilterParam,
  ConversationViewRule,
} from '@/lib/shared/conversation/views'
import { buildInboxListParams, type InboxListParams } from '@/lib/client/conversation/inbox-scope'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@tanstack/react-start', async (importOriginal) => {
  const { withServerFnsInProcess } = await import('@/test/server-fns-in-process')
  return withServerFnsInProcess(await importOriginal<typeof import('@tanstack/react-start')>())
})
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: async () => ({ principal: { id: actor.principalId } }),
  policyActorFromAuth: async () => actor,
}))
vi.mock('@/lib/server/domains/settings/settings.tickets', () => ({
  getStageLabels: async () => ({ received: 'Received' }),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  SCOPED_KEYS,
  seedConversation,
  seedPerson,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  conversations,
  conversationTagAssignments,
  conversationTags,
  eq,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
} from '@/lib/server/db'
import { listInboxItemsFn } from '@/lib/server/functions/inbox'
import { listInboxItemsSchema } from '@/lib/shared/schemas/inbox-list'
// Load both lazy list branches before the first rollback transaction starts.
import { listConversationsForAgent } from '../../conversation/conversation.query'
import '../../tickets/ticket.service'

import { evaluateCondition } from '@/lib/shared/workflows/condition.evaluator'
import { resolveConditionContext } from '../../workflows/condition.context'
import { audienceConditionSchema } from '../../workflows/workflow.schemas'
import { createInboxView } from '../../api/inbox-contract'
import {
  createView,
  listViewsForPrincipal,
} from '../../conversation-views/conversation-views.service'

let timezone = 'UTC'
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: true, timezone, intervals: [] }),
}))

const fixture = await createDbTestFixture()
let actor: Actor
let requester: PrincipalId

beforeEach(async () => {
  await fixture.begin()
  actor = { principalId: null, role: null, principalType: 'service', segmentIds: new Set() }
  requester = (await seedPerson('requester', 'user')).id
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function view(rules: ConversationViewRule[], limit = 50, cursor?: string) {
  const params = buildInboxListParams(
    { kind: 'custom', viewId: createId('conversation_view') },
    'open',
    'all',
    '',
    undefined,
    undefined,
    { rules }
  )
  return list(params, limit, cursor)
}

async function list(params: InboxListParams, limit = 50, cursor?: string) {
  const data = listInboxItemsSchema.parse({ ...params, limit, cursor })
  const page = await listInboxItemsFn({ data })
  return {
    ids: page.items.map((item) =>
      item.kind === 'conversation' ? item.conversation.id : item.ticket.id
    ),
    cursor: page.cursor,
  }
}

const conversationKind = { field: 'kind', value: 'conversation' } as const
const ticketKind = { field: 'kind', value: 'ticket' } as const
const customer = { field: 'ticket_type', value: 'customer' } as const
const office = { field: 'ticket_type', value: 'back_office' } as const

async function link(
  ticket: typeof tickets.$inferSelect,
  conversation: typeof conversations.$inferSelect
) {
  await testDb.insert(ticketConversations).values({
    ticketId: ticket.id,
    ticketType: ticket.type,
    conversationId: conversation.id,
  })
}

async function officeTicket(
  customAttributes: Record<string, unknown> = {},
  assignee?: PrincipalId
) {
  const ticket = await seedTicket({ requester, type: 'back_office', assignee })
  await testDb.update(tickets).set({ customAttributes }).where(eq(tickets.id, ticket.id))
  return ticket
}

describe('saved views through the unified list', () => {
  it('lists the same rows as the built-in ticket scopes, with each pair shown once', async () => {
    const { conversation } = await seedConversation({})
    await link(await seedTicket({ requester }), conversation)
    await seedConversation({})
    const standalone = await seedTicket({ requester })
    const backOffice = await officeTicket()
    const tracker = await seedTicket({ requester, type: 'tracker' })
    const scopes = [
      ['tickets_all', ticketKind, [conversation.id, standalone.id, backOffice.id, tracker.id]],
      ['tickets_customer', customer, [conversation.id, standalone.id]],
      ['tickets_back_office', office, [backOffice.id]],
      ['tickets_tracker', { field: 'ticket_type', value: 'tracker' }, [tracker.id]],
    ] as const
    for (const [scope, rule, expected] of scopes) {
      const builtIn = await list(
        buildInboxListParams({ kind: 'view', view: scope }, 'all', 'all', '')
      )
      expect([...builtIn.ids].sort()).toEqual([...expected].sort())
      expect.soft(await view([rule]), scope).toEqual(builtIn)
    }
  })

  it('lists a pair once when its conversation matches every saved ticket rule', async () => {
    const [tag] = await testDb.insert(conversationTags).values({ name: 'Follow up' }).returning()
    const { conversation } = await seedConversation({})
    const { conversation: other } = await seedConversation({})
    for (const row of [conversation, other]) {
      const ticket = await seedTicket({ requester })
      await link(ticket, row)
      await testDb.insert(conversationTagAssignments).values({
        conversationId: row.id,
        conversationTagId: tag.id,
      })
      await testDb
        .update(conversations)
        .set({
          source: 'email',
          waitingSince: new Date(),
          customAttributes: { plan: row === conversation ? 'gold' : 'silver' },
        })
        .where(eq(conversations.id, row.id))
      await testDb
        .update(tickets)
        .set({
          customAttributes: { plan: row === conversation ? 'silver' : 'gold' },
        })
        .where(eq(tickets.id, ticket.id))
    }
    await officeTicket({ plan: 'gold' })
    const rules: ConversationViewRule[] = [
      ticketKind,
      { field: 'tag', value: tag.id },
      { field: 'source', value: 'email' },
      { field: 'waiting', value: true },
      { field: 'attribute', key: 'plan', operator: 'eq', value: 'gold' },
    ]
    expect((await view(rules)).ids).toEqual([conversation.id])
  })

  it('checks stage and category on the ticket even when the conversation is open', async () => {
    const { conversation } = await seedConversation({})
    const pair = await seedTicket({ requester })
    await link(pair, conversation)
    await link(await seedTicket({ requester }), (await seedConversation({})).conversation)
    await testDb
      .update(ticketStatuses)
      .set({ category: 'pending', publicStage: 'in_progress' })
      .where(eq(ticketStatuses.id, pair.statusId))
    await officeTicket()
    const pending = { field: 'ticket_status_category', value: 'pending' } as const
    const stage = { field: 'ticket_stage', value: 'in_progress' } as const
    const open = { field: 'status', value: 'open' } as const
    const params = buildInboxListParams(
      { kind: 'view', view: 'tickets_customer' },
      'open',
      'all',
      ''
    )
    expect
      .soft((await list({ ...params, ticketStage: stage.value })).ids)
      .toEqual([conversation.id])
    expect
      .soft((await list({ ...params, ticketStatusCategory: pending.value })).ids)
      .toEqual([conversation.id])
    expect.soft((await view([stage])).ids).toEqual([conversation.id])
    expect.soft((await view([pending])).ids).toEqual([conversation.id])
    expect
      .soft((await view([ticketKind, customer, open, pending, stage])).ids)
      .toEqual([conversation.id])
    expect((await view([ticketKind, pending, { field: 'status', value: 'closed' }])).ids).toEqual(
      []
    )
  })

  it('pages through alternating pairs and standalone tickets after filtering both branches', async () => {
    const matches: string[] = []
    for (const [index, size] of [1, 1, 3, 4, 5, 6, 1, 7].entries()) {
      const at = new Date(Date.now() - index * 60000)
      if (index % 2 === 0) {
        const { conversation } = await seedConversation({})
        await link(await seedTicket({ requester }), conversation)
        await testDb
          .update(conversations)
          .set({ lastMessageAt: at, customAttributes: { size } })
          .where(eq(conversations.id, conversation.id))
        if (size > 2) matches.push(conversation.id)
      } else {
        const ticket = await officeTicket({ size })
        await testDb.update(tickets).set({ updatedAt: at }).where(eq(tickets.id, ticket.id))
        if (size > 2) matches.push(ticket.id)
      }
    }
    const rules: ConversationViewRule[] = [
      ticketKind,
      { field: 'attribute', key: 'size', operator: 'gt', value: 2 },
    ]
    const first = await view(rules, 2)
    expect(first.ids).toEqual(matches.slice(0, 2))
    expect(first.cursor).toBeTruthy()
    const second = await view(rules, 2, first.cursor!)
    expect(second.ids).toEqual(matches.slice(2, 4))
    expect(second.cursor).toBeTruthy()
    expect(await view(rules, 2, second.cursor!)).toEqual({ ids: matches.slice(4), cursor: null })
  })

  it.each(['tag', 'source', 'waiting'] as const)(
    'applies %s to pairs and linked tickets, excluding unlinked rows',
    async (field) => {
      const { conversation } = await seedConversation({})
      const { conversation: other } = await seedConversation({})
      const [tag] = await testDb.insert(conversationTags).values({ name: 'Follow up' }).returning()
      await testDb
        .insert(conversationTagAssignments)
        .values({ conversationId: conversation.id, conversationTagId: tag.id })
      await testDb
        .update(conversations)
        .set({ source: 'email', waitingSince: new Date() })
        .where(eq(conversations.id, conversation.id))
      await link(await seedTicket({ requester }), conversation)
      await link(await seedTicket({ requester }), other)
      const match = await officeTicket()
      await link(match, conversation)
      await link(await officeTicket(), other)
      await officeTicket()
      const rule: ConversationViewRule =
        field === 'waiting'
          ? { field, value: true }
          : { field, value: field === 'tag' ? tag.id : 'email' }
      expect((await view([conversationKind, rule])).ids).toEqual([conversation.id])
      expect((await view([office, rule])).ids).toEqual([match.id])
    }
  )

  it('requires the same visible linked conversation to satisfy all conversation rules', async () => {
    const viewer = await seedPerson('viewer', 'member', { keys: SCOPED_KEYS })
    const other = await seedPerson('other', 'member')
    actor = {
      principalId: viewer.id,
      role: 'member',
      principalType: 'user',
      permissions: new Set(SCOPED_KEYS),
      segmentIds: new Set(),
    }
    const { conversation: visible } = await seedConversation({ assignee: viewer.id })
    const { conversation: hidden } = await seedConversation({ assignee: other.id })
    const { conversation: email } = await seedConversation({})
    const { conversation: waiting } = await seedConversation({})
    for (const row of [visible, hidden, email, waiting]) {
      await testDb
        .update(conversations)
        .set({
          source: row === waiting ? 'widget' : 'email',
          waitingSince: row === email ? null : new Date(),
        })
        .where(eq(conversations.id, row.id))
    }
    const match = await officeTicket({}, viewer.id)
    await link(match, visible)
    await link(await officeTicket({}, viewer.id), hidden)
    await link(await officeTicket({}, other.id), visible)
    const split = await officeTicket({}, viewer.id)
    await link(split, email)
    await link(split, waiting)
    const rules: ConversationViewRule[] = [
      { field: 'source', value: 'email' },
      { field: 'waiting', value: true },
    ]
    expect((await view([ticketKind, ...rules])).ids).toEqual([match.id])
    expect((await view([conversationKind, ...rules])).ids).toEqual([visible.id])
    const hiddenTicket = await seedTicket({ requester, assignee: other.id })
    await link(hiddenTicket, visible)
    await link(await seedTicket({ requester, assignee: viewer.id }), hidden)
    for (const scope of ['tickets_all', 'tickets_customer'] as const) {
      const params = buildInboxListParams({ kind: 'view', view: scope }, 'open', 'all', '')
      const page = await listInboxItemsFn({ data: listInboxItemsSchema.parse(params) })
      expect(page.items.filter((item) => item.kind === 'conversation')).toMatchObject([
        { conversation: { id: visible.id }, linkedTicket: null },
      ])
    }
    expect.soft((await view([customer, ...rules])).ids).toEqual([visible.id])
    expect(
      (await view([customer, { field: 'ticket_status_category', value: 'open' }])).ids
    ).toEqual([])
    expect(
      (await view([conversationKind, ...rules, { field: 'ticket_type', value: 'customer' }])).ids
    ).toEqual([])
  })

  it('uses the conversation value shown on the pair and requires a matching paired ticket', async () => {
    const { conversation } = await seedConversation({})
    const { conversation: plain } = await seedConversation({})
    const { conversation: wrong } = await seedConversation({})
    const pair = await seedTicket({ requester })
    await link(pair, conversation)
    await link(await seedTicket({ requester }), wrong)
    await testDb
      .update(ticketStatuses)
      .set({ publicStage: 'received' })
      .where(eq(ticketStatuses.id, pair.statusId))
    await testDb
      .update(tickets)
      .set({ customAttributes: { plan: 'silver' } })
      .where(eq(tickets.id, pair.id))
    for (const row of [conversation, plain, wrong]) {
      await testDb
        .update(conversations)
        .set({ customAttributes: { plan: { v: 'gold' } } })
        .where(eq(conversations.id, row.id))
    }
    const rules: ConversationViewRule[] = [
      conversationKind,
      { field: 'ticket_stage', value: 'received' },
    ]
    expect(
      (await view([...rules, { field: 'attribute', key: 'plan', operator: 'eq', value: 'gold' }]))
        .ids
    ).toEqual([conversation.id])
    expect(
      (await view([...rules, { field: 'attribute', key: 'plan', operator: 'eq', value: 'silver' }]))
        .ids
    ).toEqual([])
    expect((await view([conversationKind, office])).ids).toEqual([])
    expect(
      (
        await view([conversationKind, { field: 'ticket_status_category', value: 'open' }])
      ).ids.sort()
    ).toEqual([conversation.id, wrong.id].sort())
  })

  it('keeps both status constraints when they disagree', async () => {
    await officeTicket()
    expect(
      (
        await view([
          { field: 'ticket_status_category', value: 'pending' },
          { field: 'status', value: 'open' },
        ])
      ).ids
    ).toEqual([])
  })

  it('matches ticket attributes with the conversation operators, including absent and archived keys', async () => {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'plan', label: 'Plan', fieldType: 'text', archivedAt: new Date() })
    const a = await officeTicket({ plan: { v: 'Gold' }, size: 5, topics: ['one'], active: false })
    const b = await officeTicket({ plan: 'Silver', size: { v: 2 }, topics: ['two'] })
    const cases: Array<[ConversationAttributeFilterParam, string[]]> = [
      [{ key: 'plan', operator: 'contains', value: 'GOL' }, [a.id]],
      [{ key: 'plan', operator: 'not_contains', value: 'old' }, [b.id]],
      [{ key: 'plan', operator: 'neq', value: 'Gold' }, [b.id]],
      [{ key: 'size', operator: 'gt', value: 2 }, [a.id]],
      [{ key: 'size', operator: 'gte', value: 5 }, [a.id]],
      [{ key: 'size', operator: 'lt', value: 5 }, [b.id]],
      [{ key: 'size', operator: 'lte', value: 2 }, [b.id]],
      [{ key: 'topics', operator: 'includes_any', value: ['one'] }, [a.id]],
      [{ key: 'topics', operator: 'excludes_all', value: ['one'] }, [b.id]],
      [{ key: 'active', operator: 'eq', value: false }, [a.id]],
      [{ key: 'active', operator: 'is_set' }, [a.id]],
      [{ key: 'active', operator: 'is_empty' }, [b.id]],
      [{ key: 'unknown', operator: 'eq', value: 'absent' }, []],
    ]
    for (const [filter, expected] of cases) {
      expect(
        (await view([office, { field: 'attribute', ...filter }])).ids,
        filter.operator
      ).toEqual(expected)
    }
  })

  it('ignores incomplete comparisons in conversation and ticket views', async () => {
    const { conversation } = await seedConversation({})
    const ticket = await officeTicket()
    const attributeFilters: ConversationAttributeFilterParam[] = [
      { key: 'plan', operator: 'eq' },
      { key: 'plan', operator: 'neq' },
      { key: 'plan', operator: 'contains', value: '' },
      { key: 'plan', operator: 'not_contains', value: false },
      { key: 'size', operator: 'gt', value: 'large' },
      { key: 'topics', operator: 'includes_any', value: [] },
      { key: 'topics', operator: 'excludes_all' },
    ]
    const legacy = await listConversationsForAgent({ attributeFilters }, actor)
    expect.soft(legacy.conversations.map((row) => row.id)).toEqual([conversation.id])
    const rules = attributeFilters.map((filter) => ({ field: 'attribute' as const, ...filter }))
    expect.soft((await view([conversationKind, ...rules])).ids).toEqual([conversation.id])
    expect((await view([ticketKind, ...rules])).ids).toEqual([ticket.id])
  })

  it('rejects incompatible stored values without a query error', async () => {
    await officeTicket({ size: 'small', topics: 'old' })
    const rules: ConversationViewRule[] = [
      { field: 'attribute', key: 'size', operator: 'gt', value: 2 },
      { field: 'attribute', key: 'topics', operator: 'includes_any', value: ['old'] },
      { field: 'attribute', key: 'topics', operator: 'excludes_all', value: ['old'] },
    ]
    for (const rule of rules) {
      expect((await view([office, rule])).ids).toEqual([])
    }
  })

  it('applies every attribute before the page limit and cursor', async () => {
    const matches: string[] = []
    for (const [index, size] of [8, 4, 1, 3, 9, 5].entries()) {
      const ticket = await officeTicket({ size })
      await testDb
        .update(tickets)
        .set({ updatedAt: new Date(Date.now() - index * 60000) })
        .where(eq(tickets.id, ticket.id))
      if (size >= 3 && size <= 5) matches.push(ticket.id)
    }
    const rules: ConversationViewRule[] = [
      office,
      { field: 'attribute', key: 'size', operator: 'gte', value: 3 },
      { field: 'attribute', key: 'size', operator: 'lte', value: 5 },
    ]
    const first = await view(rules, 2)
    expect(first.ids).toEqual(matches.slice(0, 2))
    expect(first.cursor).toBeTruthy()
    expect(await view(rules, 2, first.cursor!)).toEqual({ ids: matches.slice(2), cursor: null })
  })
})

describe('workspace date rules', () => {
  afterEach(() => {
    vi.useRealTimers()
    timezone = 'UTC'
  })

  const utc = '2024-03-01T00:00:00Z'
  it.each([
    ['before', '2024-03-01', '2024-02-29', true, 'UTC', utc],
    ['before', 0, '2024-03-01', false, 'UTC', utc],
    ['after', '2024-02-29', '2024-03-01T00:15:00+14:00', true, 'UTC', utc],
    ['on', '2024-02-29', '2024-02-29T23:00:00.123-08:00', true, 'UTC', utc],
    ['on', -1, '2024-02-29', true, 'UTC', utc],
    ['before', 0, '2024-12-31', true, 'Asia/Tokyo', '2024-12-31T15:00:00Z'],
    ['before', 0, '2024-12-31', false, 'Asia/Tokyo', '2024-12-31T14:59:59Z'],
    ['on', 0, '2024-12-31', true, 'America/Los_Angeles', '2025-01-01T07:59:59Z'],
    ['on', 0, '2025-01-01', true, 'America/Los_Angeles', '2025-01-01T08:00:00Z'],
    ['on', 1, '2024-04-01', true, 'Europe/London', '2024-03-31T22:59:59Z'],
    ['after', -1, '2024-11-03', true, 'America/New_York', '2024-11-03T06:30:00Z'],
    ['in_next_days', 7, '2024-03-01', true, 'UTC', utc],
    ['in_next_days', 7, '2024-03-07', true, 'UTC', utc],
    ['in_next_days', 7, '2024-03-08', false, 'UTC', utc],
    ['in_next_days', 7, '2024-02-29', false, 'UTC', utc],
    ['on', 0, '', false, 'UTC', utc],
    ['after', 0, null, false, 'UTC', utc],
    ['before', 0, undefined, false, 'UTC', utc],
    ['before', 0, '2023-02-29', false, 'UTC', utc],
    ['after', 0, '2025-04-31', false, 'UTC', utc],
    ['on', 0, '2024-03-01T27:00Z', false, 'UTC', utc],
    ['after', 0, 'oops', false, 'UTC', utc],
    ['on', 0, { v: '2024-03-01', src: 'workflow', at: utc }, true, 'UTC', utc],
    ['on', 0, { v: '2024-03-01' }, false, 'UTC', utc],
  ] as const)(
    '%s %s against %j in the list and workflow (%s, %s, %s)',
    async (operator, value, stored, expected, zone, at) => {
      timezone = zone
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(at))
      await testDb
        .insert(conversationAttributeDefinitions)
        .values({ key: 'due', label: 'Due', fieldType: 'date' })
      const { conversation } = await seedConversation({})
      await link(await seedTicket({ requester }), conversation)
      const customAttributes = { due: stored }
      const ticket = await officeTicket({
        due: typeof stored === 'string' ? { v: stored, src: 'teammate', at: utc } : stored,
      })
      await testDb
        .update(conversations)
        .set({ customAttributes })
        .where(eq(conversations.id, conversation.id))
      const ctx = await resolveConditionContext(conversation.id)
      expect
        .soft(evaluateCondition({ field: 'conversation.attr.due', op: operator, value }, ctx!))
        .toBe(expected)
      const filter = { key: 'due', operator, value }
      const legacy = await listConversationsForAgent({ attributeFilters: [filter] }, actor)
      expect.soft(legacy.conversations.some((row) => row.id === conversation.id)).toBe(expected)
      const page = await view([ticketKind, { field: 'attribute', ...filter }])
      expect(page.ids.sort()).toEqual(expected ? [conversation.id, ticket.id].sort() : [])
    }
  )

  it('does not treat a bare ticket form answer as a workspace date with the same key', async () => {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'due', label: 'Due', fieldType: 'date' })
    const [type] = await testDb
      .insert(ticketTypes)
      .values({
        name: 'Request',
        slug: createId('ticket_type'),
        category: 'back_office',
        fields: [
          {
            key: 'due',
            label: 'Due',
            type: 'date',
            required: false,
            visibleToCustomer: true,
            order: 0,
          },
        ],
      })
      .returning()
    const form = await officeTicket({ due: '2024-03-01' })
    await testDb.update(tickets).set({ ticketTypeId: type.id }).where(eq(tickets.id, form.id))
    // Without that form field, the bare date is an old workspace value.
    const old = await officeTicket({ due: '2024-03-01' })
    expect(
      (
        await view([
          ticketKind,
          { field: 'attribute', key: 'due', operator: 'on', value: '2024-03-01' },
        ])
      ).ids
    ).toEqual([old.id])
  })

  it('keeps a relative date in the saved view when the day changes', async () => {
    const rule = { field: 'attribute', key: 'due', operator: 'before', value: 0 } as const
    const input = createInboxView.parse({ name: 'Overdue', filters: { rules: [rule] } })
    const id = await createView(input, requester)
    const saved = (await listViewsForPrincipal(requester)).find((v) => v.id === id)!
    expect(saved.filters.rules).toEqual([rule])
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'due', label: 'Due', fieldType: 'date' })
    const ticket = await officeTicket({ due: { v: '2024-03-01', src: 'teammate', at: utc } })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(utc))
    expect((await view([ticketKind, ...saved.filters.rules])).ids).toEqual([])
    vi.setSystemTime(new Date('2024-03-02T00:00:00Z'))
    expect((await view([ticketKind, ...saved.filters.rules])).ids).toEqual([ticket.id])
  })

  it.each([
    undefined,
    null,
    true,
    ['2024-01-01'],
    1.1,
    3651,
    -3651,
    '7',
    '2024-02-30',
    '2024-01-01T00:00Z',
  ])('rejects invalid date targets %j', (value) => {
    const rule = { key: 'due', operator: 'before', value }
    expect(listInboxItemsSchema.safeParse({ facet: 'all', attributeFilters: [rule] }).success).toBe(
      false
    )
    expect(
      createInboxView.safeParse({
        name: 'Due',
        filters: { rules: [{ field: 'attribute', ...rule }] },
      }).success
    ).toBe(false)
    expect(
      audienceConditionSchema.safeParse({ field: 'conversation.attr.due', op: 'before', value })
        .success
    ).toBe(false)
  })

  it('only allows date operators on workspace attributes and positive windows', async () => {
    const condition = { field: 'conversation.attr.due', op: 'in_next_days', value: 7 }
    expect(audienceConditionSchema.safeParse(condition).success).toBe(true)
    expect(
      audienceConditionSchema.safeParse({ ...condition, field: 'person.attr.due' }).success
    ).toBe(false)
    expect(audienceConditionSchema.safeParse({ ...condition, value: 0 }).success).toBe(false)
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'due', label: 'Due', fieldType: 'text' })
    const { conversation } = await seedConversation({})
    const customAttributes = { due: '2024-03-01' }
    await officeTicket({ due: { v: customAttributes.due, src: 'teammate', at: utc } })
    await testDb
      .update(conversations)
      .set({ customAttributes })
      .where(eq(conversations.id, conversation.id))
    const ctx = await resolveConditionContext(conversation.id)
    expect(evaluateCondition({ ...condition, op: 'on', value: customAttributes.due }, ctx!)).toBe(
      false
    )
    expect(
      (
        await view([
          ticketKind,
          { field: 'attribute', key: 'due', operator: 'on', value: customAttributes.due },
        ])
      ).ids
    ).toEqual([])
  })
})
