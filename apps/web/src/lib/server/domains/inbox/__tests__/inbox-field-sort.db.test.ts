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
import {
  SCOPED_KEYS,
  seedConversation,
  seedPerson,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  conversations,
  eq,
  ticketConversations,
  tickets,
  ticketTypes,
} from '@/lib/server/db'
import { listInboxItemsFn } from '@/lib/server/functions/inbox'
import { listInboxItemsSchema } from '@/lib/shared/schemas/inbox-list'
// Load both lazy list branches before the first rollback transaction starts.
import { listConversationsForAgent } from '../../conversation/conversation.query'
import '../../tickets/ticket.service'

import { createInboxView } from '../../api/inbox-contract'
import {
  createView,
  listViewsForPrincipal,
} from '../../conversation-views/conversation-views.service'

vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: true, timezone: 'UTC', intervals: [] }),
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

describe('ticket field sort', () => {
  it.each([
    ['text', 'apple', 'Zoo', 1],
    ['long_text', 'alpha', 'Beta', false],
    ['number', 2, 10, '1'],
    ['date', '2024-02-29T23:00:00-08:00', '2024-03-01', '2023-02-29'],
    ['checkbox', false, true, 'no'],
    ['select', 'Old', 'Oak', 'missing'],
  ] as const)(
    'sorts only visible %s answers of the selected type',
    async (key, low, high, wrong) => {
      const [type] = await testDb
        .insert(ticketTypes)
        .values({
          name: 'Request',
          slug: createId('ticket_type'),
          category: 'customer',
          fields: [
            {
              type: key,
              key,
              label: key,
              order: 0,
              visibleToCustomer: false,
              required: false,
              ...(key === 'select'
                ? { options: ['Zulu', 'Oak'], optionAliases: { Old: 'Zulu' } }
                : {}),
            },
          ],
        })
        .returning()
      async function add(customAttributes: Record<string, unknown>, assignee: PrincipalId) {
        const ticket = await seedTicket({ requester, assignee })
        await testDb
          .update(tickets)
          .set({ ticketTypeId: type.id, customAttributes })
          .where(eq(tickets.id, ticket.id))
        return ticket
      }
      const viewer = await seedPerson('viewer', 'member', { keys: SCOPED_KEYS })
      const other = await seedPerson('other', 'member')
      actor = {
        principalId: viewer.id,
        role: 'member',
        principalType: 'user',
        permissions: new Set(SCOPED_KEYS),
        segmentIds: new Set(),
      }
      const { conversation } = await seedConversation({ assignee: viewer.id })
      await link(await add({ [key]: low }, viewer.id), conversation)
      const standalone = await add({ [key]: high }, viewer.id)
      const { conversation: hidden } = await seedConversation({ assignee: viewer.id })
      await link(await add({ [key]: low }, other.id), hidden)
      await add({ [key]: low }, other.id)
      const invalid = await add({ [key]: wrong }, viewer.id)
      const unrelated = await officeTicket({ [key]: low }, viewer.id)
      for (const direction of ['asc', 'desc']) {
        const page = await sorted(direction + ':' + type.id + ':' + key)
        const ordered = [conversation.id, standalone.id]
        expect(page.ids.slice(0, 2)).toEqual(direction === 'asc' ? ordered : ordered.reverse())
        expect(page.ids.slice(2).sort()).toEqual([hidden.id, invalid.id, unrelated.id].sort())
        expect(page.values.slice(2)).toEqual([undefined, undefined, undefined])
        expect(page.values[direction === 'asc' ? 0 : 1]).toEqual(
          key === 'select' ? 'Zulu' : key === 'date' ? '2024-02-29' : low
        )
      }
    }
  )
})

async function sorted(fieldSort: string, limit = 50, cursor?: string) {
  const page = await listInboxItemsFn({
    data: listInboxItemsSchema.parse({ facet: 'all', fieldSort, limit, cursor }),
  })
  return {
    ids: page.items.map((item) =>
      item.kind === 'conversation' ? item.conversation.id : item.ticket.id
    ),
    values: page.items.map((item) => item.sortField?.value),
    cursor: page.cursor,
  }
}

describe('workspace field sort', () => {
  it.each([
    ['text', 'apple', 'Zoo', 7],
    ['date', '2024-02-29T23:00:00-08:00', '2024-03-01', '2024-02-30'],
    ['number', 2, 10, '1'],
    ['select', 'z', 'a', 'removed'],
    ['checkbox', false, true, 'false'],
  ] as const)(
    'sorts %s on pairs and standalone tickets, with invalid values last',
    async (fieldType, low, high, wrong) => {
      await testDb.insert(conversationAttributeDefinitions).values({
        key: 'custom',
        label: 'Custom',
        fieldType,
        options:
          fieldType === 'select'
            ? [
                { id: 'z', label: 'Zulu' },
                { id: 'a', label: 'Alpha' },
              ]
            : null,
      })
      const { conversation } = await seedConversation({})
      await link(await seedTicket({ requester }), conversation)
      await testDb
        .update(conversations)
        .set({ customAttributes: { custom: { v: low, src: 'teammate' } } })
        .where(eq(conversations.id, conversation.id))
      const other = await officeTicket({ custom: high })
      const invalid = await officeTicket({ custom: wrong })
      const asc = await sorted('asc:attribute:custom')
      expect(asc.ids).toEqual([conversation.id, other.id, invalid.id])
      expect(asc.values).toEqual([
        fieldType === 'date' ? '2024-02-29' : fieldType === 'select' ? 'Zulu' : low,
        fieldType === 'select' ? 'Alpha' : high,
        undefined,
      ])
      expect((await sorted('desc:attribute:custom')).ids).toEqual([
        other.id,
        conversation.id,
        invalid.id,
      ])
      const legacy = await listConversationsForAgent({ fieldSort: 'asc:attribute:custom' }, actor)
      expect(legacy.sortFields?.[conversation.id]?.value).toEqual(asc.values[0])
    }
  )

  it.each(['asc', 'desc'])(
    'pages across tied and empty values in both branches (%s)',
    async (direction) => {
      await testDb
        .insert(conversationAttributeDefinitions)
        .values({ key: 'score', label: 'Score', fieldType: 'number' })
      const ids = []
      for (const score of [2, 2, 9, null, null]) {
        const { conversation } = await seedConversation({})
        await testDb
          .update(conversations)
          .set({ customAttributes: { score } })
          .where(eq(conversations.id, conversation.id))
        ids.push(conversation.id, (await officeTicket({ score })).id)
      }
      const seen: string[] = []
      const values: unknown[] = []
      let cursor: string | null = null
      do {
        const page = await sorted(direction + ':attribute:score', 2, cursor ?? undefined)
        seen.push(...page.ids)
        values.push(...page.values)
        cursor = page.cursor
      } while (cursor && seen.length <= ids.length)
      expect(seen.sort()).toEqual(ids.sort())
      expect(values).toEqual([
        ...(direction === 'asc' ? [2, 2, 2, 2, 9, 9] : [9, 9, 2, 2, 2, 2]),
        undefined,
        undefined,
        undefined,
        undefined,
      ])
    }
  )

  it('keeps the cursor short for long text and still shows all of it', async () => {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'notes', label: 'Notes', fieldType: 'text' })
    const notes = 'a'.repeat(60_000)
    const ids = [(await officeTicket({ notes })).id, (await officeTicket({ notes })).id]
    const first = await sorted('asc:attribute:notes', 1)
    expect(first.values).toEqual([notes])
    expect(first.cursor!.length).toBeLessThan(2000)
    const second = await sorted('asc:attribute:notes', 1, first.cursor!)
    expect([...first.ids, ...second.ids].sort()).toEqual(ids.sort())
  })

  it('continues from the emitted value when the anchor moves past the next row', async () => {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'score', label: 'Score', fieldType: 'number' })
    const anchor = await officeTicket({ score: 1 })
    const next = await officeTicket({ score: 2 })
    const last = await officeTicket({ score: 3 })
    const first = await sorted('asc:attribute:score', 1)
    expect(first.ids).toEqual([anchor.id])
    await testDb
      .update(tickets)
      .set({ customAttributes: { score: 10 } })
      .where(eq(tickets.id, anchor.id))
    const second = await sorted('asc:attribute:score', 1, first.cursor!)
    expect(second.ids).toEqual([next.id])
    const third = await sorted('asc:attribute:score', 1, second.cursor!)
    expect(third.ids).toEqual([last.id])
    expect(third.cursor).toBeNull()
  })

  it('never repeats a conversation that moved behind the remaining tickets', async () => {
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'score', label: 'Score', fieldType: 'number' })
    const { conversation } = await seedConversation({})
    const score = (value: number) =>
      testDb
        .update(conversations)
        .set({ customAttributes: { score: value } })
        .where(eq(conversations.id, conversation.id))
    await score(1)
    const next = await officeTicket({ score: 2 })
    const last = await officeTicket({ score: 3 })
    const first = await sorted('asc:attribute:score', 1)
    expect(first.ids).toEqual([conversation.id])
    await score(10)
    const second = await sorted('asc:attribute:score', 1, first.cursor!)
    expect(second.ids).toEqual([next.id])
    const third = await sorted('asc:attribute:score', 1, second.cursor!)
    expect(third.ids).toEqual([last.id])
    expect(third.cursor).toBeNull()
  })

  it('falls back to recent when the saved field disappears or cannot be sorted', async () => {
    await testDb.insert(conversationAttributeDefinitions).values([
      { key: 'old', label: 'Old', fieldType: 'number', archivedAt: new Date() },
      { key: 'many', label: 'Many', fieldType: 'multi_select' },
    ])
    const ticket = await officeTicket({ old: 1, many: ['x'] })
    const { conversation } = await seedConversation({})
    await testDb
      .update(conversations)
      .set({ lastMessageAt: new Date(Date.now() + 60000) })
      .where(eq(conversations.id, conversation.id))
    for (const key of ['old', 'many', 'missing']) {
      const fieldSort = 'asc:attribute:' + key
      expect(listInboxItemsSchema.parse({ facet: 'all', fieldSort })).toHaveProperty(
        'fieldSort',
        fieldSort
      )
      const page = await sorted(fieldSort)
      expect(page.ids).toEqual([conversation.id, ticket.id])
      expect(page.values).toEqual([undefined, undefined])
    }
  })

  it('keeps a saved field sort outside the legacy sort enum', async () => {
    const filters = { rules: [], fieldSort: 'asc:attribute:due' }
    const input = createInboxView.parse({ name: 'By due date', filters, sort: null })
    const id = await createView(input, requester)
    expect((await listViewsForPrincipal(requester)).find((v) => v.id === id)).toMatchObject({
      filters,
      sort: null,
    })
    expect(listInboxItemsSchema.safeParse({ facet: 'open', fieldSort: 'asc:bad:id' }).success).toBe(
      false
    )
  })
})

it('returns sorted values and accepts its own field cursor over REST', async () => {
  const { listInbox } = await import('../../api/inbox')
  const { personalContext } = await import('../../api/__tests__/personal-context')
  const auth = personalContext(
    ['read:chat'],
    'conversation.view',
    'conversation.view_all',
    'ticket.view',
    'ticket.view_all'
  )
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'score', label: 'Score', fieldType: 'number' })
  await officeTicket({ score: 2 })
  await officeTicket({ score: 10 })
  const url = new URL('https://example.test/api/v1/inbox?fieldSort=asc:attribute:score&limit=1')
  const first = await listInbox(auth, url)
  expect(first.data[0]).toMatchObject({ sortField: { label: 'Score', value: 2 } })
  url.searchParams.set('cursor', first.pagination.cursor!)
  expect((await listInbox(auth, url)).data[0]).toMatchObject({ sortField: { value: 10 } })
})

it('restarts a conversation list safely if the field is archived between pages', async () => {
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'score', label: 'Score', fieldType: 'number' })
  const { conversation } = await seedConversation({})
  await testDb
    .update(conversations)
    .set({ customAttributes: { score: 1 } })
    .where(eq(conversations.id, conversation.id))
  const { conversation: later } = await seedConversation({})
  await testDb
    .update(conversations)
    .set({ lastMessageAt: new Date(Date.now() + 60000) })
    .where(eq(conversations.id, later.id))
  const filter = { fieldSort: 'asc:attribute:score', limit: 1 }
  const first = await listConversationsForAgent(filter, actor)
  expect(first.conversations[0].id).toBe(conversation.id)
  await testDb
    .update(conversationAttributeDefinitions)
    .set({ archivedAt: new Date() })
    .where(eq(conversationAttributeDefinitions.key, 'score'))
  const page = await listConversationsForAgent({ ...filter, before: first.nextCursor! }, actor)
  expect(page.conversations[0].id).toBe(later.id)
})

it('does not show a previous page row again after its field is cleared', async () => {
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'score', label: 'Score', fieldType: 'number' })
  const changed = await officeTicket({ score: 1 })
  const anchor = await officeTicket({ score: 2 })
  const third = await officeTicket({ score: 3 })
  const first = await sorted('asc:attribute:score', 2)
  expect(first.ids).toEqual([changed.id, anchor.id])
  await testDb.update(tickets).set({ customAttributes: {} }).where(eq(tickets.id, changed.id))
  const second = await sorted('asc:attribute:score', 2, first.cursor!)
  expect(second.ids).toEqual([third.id])
})
