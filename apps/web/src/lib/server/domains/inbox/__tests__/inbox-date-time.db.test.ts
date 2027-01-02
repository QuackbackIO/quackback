/**
 * "Date and time" fields in the inbox list, against a real database: day rules
 * count days in the office hours time zone, and sorting follows the moment.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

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
import { seedConversation, seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  conversations,
  eq,
  tickets,
  ticketTypes,
} from '@/lib/server/db'
import { listInboxItemsFn } from '@/lib/server/functions/inbox'
import { listInboxItemsSchema } from '@/lib/shared/schemas/inbox-list'
import {
  evaluateCondition,
  type ConditionOperator,
} from '@/lib/shared/workflows/condition.evaluator'
import {
  resolveConditionContext,
  resolveTicketConditionContext,
} from '../../workflows/condition.context'
// Load both lazy list branches before the first rollback transaction starts.
import '../../conversation/conversation.query'
import '../../tickets/ticket.service'

let timezone = 'UTC'
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: true, timezone, intervals: [] }),
}))

const fixture = await createDbTestFixture()
let actor: Actor
let requester: PrincipalId

beforeEach(async () => {
  await fixture.begin()
  timezone = 'UTC'
  actor = { principalId: null, role: null, principalType: 'service', segmentIds: new Set() }
  requester = (await seedPerson('requester', 'user')).id
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'call', label: 'Call', fieldType: 'date_time' })
})
afterEach(async () => {
  vi.useRealTimers()
  await fixture.rollback()
})
afterAll(fixture.close)

const saved = (v: unknown) => ({ v, src: 'teammate', at: '2026-01-01T00:00:00.000Z' })

async function chat(value?: unknown) {
  const { conversation } = await seedConversation({})
  if (value !== undefined)
    await testDb
      .update(conversations)
      .set({ customAttributes: { call: value } })
      .where(eq(conversations.id, conversation.id))
  return conversation.id
}

async function ticket(customAttributes: Record<string, unknown>, ticketTypeId?: string) {
  const row = await seedTicket({ requester, type: 'back_office' })
  await testDb
    .update(tickets)
    .set({ customAttributes, ticketTypeId: (ticketTypeId as never) ?? null })
    .where(eq(tickets.id, row.id))
  return row.id
}

async function formType() {
  const base = { required: false, visibleToCustomer: false, order: 0 }
  const [type] = await testDb
    .insert(ticketTypes)
    .values({
      name: 'Visit',
      slug: createId('ticket_type'),
      category: 'back_office',
      fields: [{ ...base, key: 'visit', label: 'Visit', type: 'date_time' }],
    })
    .returning()
  return type!.id
}

async function list(input: Record<string, unknown>) {
  const page = await listInboxItemsFn({
    data: listInboxItemsSchema.parse({ facet: 'all', limit: 50, ...input }),
  })
  return {
    ids: page.items.map((i) => (i.kind === 'conversation' ? i.conversation.id : i.ticket.id)),
    fields: page.items.map((i) => i.sortField),
    cursor: page.cursor,
  }
}

describe('day rules', () => {
  // The clocks go forward in New York on 8 March 2026, so that day has 23 hours.
  const moments = {
    before: '2026-03-08T04:59:00.000Z',
    first: '2026-03-08T05:00:00.000Z',
    last: '2026-03-09T03:59:00.000Z',
    next: '2026-03-09T04:00:00.000Z',
    dayAfter: '2026-03-10T04:00:00.000Z',
  }
  type Name = keyof typeof moments
  it.each<[ConditionOperator, unknown, Name[]]>([
    ['on', '2026-03-08', ['first', 'last']],
    ['on', 0, ['first', 'last']],
    ['before', '2026-03-08', ['before']],
    ['before', 0, ['before']],
    ['after', '2026-03-08', ['next', 'dayAfter']],
    ['after', 0, ['next', 'dayAfter']],
    ['on', -1, ['before']],
    ['in_next_days', 1, ['first', 'last']],
    ['in_next_days', 2, ['first', 'last', 'next']],
    ['is_set', undefined, ['before', 'first', 'last', 'next', 'dayAfter']],
  ])('%s %s counts days in the office hours time zone', async (operator, value, names) => {
    timezone = 'America/New_York'
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-08T16:00Z') })
    const typeId = await formType()
    const chats = new Map<string, string>()
    const own = new Map<string, string>()
    const forms = new Map<string, string>()
    for (const [name, moment] of Object.entries(moments)) {
      chats.set(name, await chat(saved(moment)))
      own.set(name, await ticket({ call: saved(moment) }))
      forms.set(name, await ticket({ visit: moment }, typeId))
    }
    // Empty values and a value from another kind of field match no day.
    await chat()
    await chat(saved('2026-03-08'))
    await ticket({ visit: '2026-03-08' }, operator === 'is_set' ? undefined : typeId)

    const rule = value === undefined ? { operator } : { operator, value }
    const wanted = (rows: Map<string, string>) => names.map((name) => rows.get(name)!)
    const attribute = await list({ attributeFilters: [{ key: 'call', ...rule }] })
    const extra = operator === 'is_set' ? 1 : 0
    expect(attribute.ids).toHaveLength(names.length * 2 + extra)
    expect(attribute.ids).toEqual(expect.arrayContaining([...wanted(chats), ...wanted(own)]))
    const answers = await list({
      ticketFieldFilters: [{ ticketTypeId: typeId, key: 'visit', ...rule }],
    })
    expect(answers.ids.sort()).toEqual(wanted(forms).sort())

    // A workflow condition decides the same way.
    const leaf = { field: 'conversation.attr.call', op: operator, value }
    for (const [name, id] of chats)
      expect(
        evaluateCondition(leaf, (await resolveConditionContext(id as never))!),
        `conversation ${name}`
      ).toBe(names.includes(name as Name))
    for (const [name, id] of own)
      expect(
        evaluateCondition(leaf, (await resolveTicketConditionContext(id as never))!),
        `ticket ${name}`
      ).toBe(names.includes(name as Name))
  })

  it('moves to another day when the office hours time zone changes', async () => {
    const id = await chat(saved('2026-07-01T22:30:00.000Z'))
    const on = (value: string) =>
      list({ attributeFilters: [{ key: 'call', operator: 'on', value }] }).then((r) => r.ids)
    expect(await on('2026-07-01')).toEqual([id])
    timezone = 'Asia/Tokyo'
    expect(await on('2026-07-01')).toEqual([])
    expect(await on('2026-07-02')).toEqual([id])
  })
})

describe('sorting', () => {
  it.each(['asc', 'desc'] as const)(
    'pages %s by the moment, with empty values last',
    async (dir) => {
      const a = await chat(saved('2026-01-02T08:00:00.000Z'))
      const b = await ticket({ call: saved('2026-01-02T15:00:00.000Z') })
      const tied = await chat(saved('2026-01-02T15:00:00.000Z'))
      const c = await ticket({ call: saved('2026-01-10T01:00:00.000Z') })
      const empty = [await chat(), await ticket({ call: saved('soon') })]
      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = await list({ fieldSort: `${dir}:attribute:call`, limit: 1, cursor })
        seen.push(...page.ids)
        cursor = page.cursor ?? undefined
      } while (cursor && seen.length < 10)
      // Of two rows with one moment, the conversation comes first either way.
      expect(seen.slice(0, 4)).toEqual(dir === 'asc' ? [a, tied, b, c] : [c, tied, b, a])
      expect(seen.slice(4).sort()).toEqual(empty.sort())
    }
  )

  it('is overdue once the moment has passed, not at the end of its day', async () => {
    timezone = 'Asia/Tokyo'
    const typeId = await formType()
    await ticket({ visit: '2026-01-02T15:00:00.000Z' }, typeId)
    const read = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
      return (await list({ fieldSort: `asc:${typeId}:visit` })).fields[0]
    }
    const field = { label: 'Visit', type: 'date_time', value: '2026-01-02T15:00:00.000Z' }
    expect(await read('2026-01-02T14:59:59Z')).toEqual({ ...field, overdue: false })
    expect(await read('2026-01-02T15:00:01Z')).toEqual({ ...field, overdue: true })
  })
})
