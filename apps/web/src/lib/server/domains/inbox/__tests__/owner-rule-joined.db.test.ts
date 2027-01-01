/**
 * The reads that scan the whole inbox apply the removed-teammate rule through
 * one join on the owner's principal, never a principal lookup per row. A
 * lookup per row inside a count or a sorted list made those reads several
 * times slower on large inboxes and pushed their cost past Postgres's JIT
 * thresholds. Asserted on the SQL each read sends.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Logger } from 'drizzle-orm'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { SCOPED_KEYS, seedPerson, type SeededPerson } from '@/lib/server/__tests__/scope-seed'
import type { Actor } from '@/lib/server/policy/types'
import { sql } from '@/lib/server/db'

const sent: string[] = []
const logger: Logger = { logQuery: (query) => sent.push(query) }

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.tickets', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.tickets')>()),
  getStageLabels: async () => ({ received: 'Received', resolved: 'Resolved' }),
}))

import { countInboxScopes } from '../inbox.query'
import { listConversationsForAgent } from '@/lib/server/domains/conversation/conversation.query'
import { listTickets } from '@/lib/server/domains/tickets/ticket.service'
import { getAdminOverview } from '@/lib/server/domains/admin-overview/admin-overview.query'
import { searchWorkspace } from '@/lib/server/domains/assistant/ask-search'
import { workspaceConversationSource } from '@/lib/server/domains/assistant/workspace-retrieval'

const fixture = await createDbTestFixture({ logger })

let admin: SeededPerson
let scoped: SeededPerson

const adminActor = (): Actor => ({
  principalId: admin.id,
  principalType: 'user',
  role: 'admin',
  segmentIds: new Set(),
})
const scopedActor = (): Actor => ({
  principalId: scoped.id,
  principalType: 'user',
  role: 'member',
  segmentIds: new Set(),
  permissions: new Set(SCOPED_KEYS),
})

/** The SQL one read sends, with the seeding before it left out. */
async function sqlOf(read: () => Promise<unknown>): Promise<string[]> {
  sent.length = 0
  await read()
  return [...sent]
}

/** Reads the rule through the join, and never looks the owner up per row. */
function expectJoined(query: string | undefined) {
  expect(query).toBeDefined()
  expect(query).toContain('left join "principal" "current_owner"')
  expect(query).not.toContain('"removed_owner"')
}

interface PlanNode {
  'Relation Name'?: string
  'Parent Relationship'?: string
  Plans?: PlanNode[]
}

function relationsUnder(node: PlanNode): string[] {
  return [
    ...(node['Relation Name'] ? [node['Relation Name']] : []),
    ...(node.Plans ?? []).flatMap(relationsUnder),
  ]
}

/**
 * The tables Postgres reads once per outer row of this query: every table
 * under a correlated SubPlan. A generic plan needs no parameter values.
 */
async function tablesReadPerRow(query: string): Promise<string[]> {
  const [row] = (await testDb.execute(
    sql.raw(`explain (generic_plan, format json) ${query}`)
  )) as unknown as Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>
  const perRow: string[] = []
  const walk = (node: PlanNode) => {
    if (node['Parent Relationship'] === 'SubPlan') perRow.push(...relationsUnder(node))
    else for (const child of node.Plans ?? []) walk(child)
  }
  walk(row['QUERY PLAN'][0].Plan)
  return perRow
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  admin = await seedPerson('admin', 'admin')
  scoped = await seedPerson('scoped', 'member', { keys: SCOPED_KEYS })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('whole-inbox reads join the owner once', () => {
  it('the inbox badge counts, for every scope', async () => {
    for (const actor of [adminActor(), scopedActor()]) {
      const queries = await sqlOf(() => countInboxScopes(actor))
      expectJoined(queries.find((q) => q.includes('FILTER') && q.includes('"conversations"')))
    }
  })

  it('the conversation list, sorted or not, for every scope', async () => {
    for (const actor of [adminActor(), scopedActor()]) {
      for (const sort of ['recent', 'priority', 'sla'] as const) {
        const queries = await sqlOf(() =>
          listConversationsForAgent(
            { status: 'open', unassignedOnly: true, sort, limit: 50 },
            actor
          )
        )
        expectJoined(queries[0])
      }
    }
  })

  it('the Unassigned ticket list', async () => {
    const queries = await sqlOf(() =>
      listTickets({ assignee: 'unassigned', sort: 'priority', limit: 50 }, adminActor())
    )
    expectJoined(queries[0])
  })

  it('the linked conversation of a filtered ticket, for a scoped teammate', async () => {
    const queries = await sqlOf(() => listTickets({ waitingOnly: true }, scopedActor()))
    expect(queries[0]).toContain('"waiting_since" is not null')
    expectJoined(queries[0])
    expect(await tablesReadPerRow(queries[0])).not.toContain('principal')
  })

  it('the waiting count and both attention lists on Home, for every scope', async () => {
    for (const actor of [adminActor(), scopedActor()]) {
      const queries = await sqlOf(() =>
        getAdminOverview({ actor, flags: { supportInbox: true, supportTickets: true } })
      )
      const waiting = queries.filter((q) => q.includes('"waiting_since" is not null'))
      // The count, the viewer's own rows and everyone else's rows.
      expect(waiting).toHaveLength(3)
      for (const query of waiting) {
        expectJoined(query)
        expect(await tablesReadPerRow(query)).not.toContain('principal')
      }
    }
  })
})

describe('keyword reads, which can match most of the inbox, join the owner once', () => {
  it("workspace search and the assistant's conversation lookup, for a scoped teammate", async () => {
    const search = await sqlOf(() =>
      searchWorkspace('refund', scopedActor(), { supportInbox: true }, { kind: 'conversation' })
    )
    expectJoined(search.find((q) => q.includes('from "conversations"')))
    const lookup = await sqlOf(() =>
      workspaceConversationSource(false, false, scopedActor()).retrieve('refund', 'team', {
        topK: 5,
      })
    )
    expectJoined(lookup.find((q) => q.includes('"conversations"')))
  })
})

describe('the inbox badge reads nothing per conversation', () => {
  it('neither the owner nor the linked customer ticket, for every scope', async () => {
    for (const actor of [adminActor(), scopedActor()]) {
      const queries = await sqlOf(() => countInboxScopes(actor))
      const badge = queries.find((q) => q.includes('FILTER') && q.includes('"conversations"'))
      expect(badge).toBeDefined()
      const perRow = await tablesReadPerRow(badge!)
      expect(perRow).not.toContain('principal')
      expect(perRow).not.toContain('ticket_conversations')
      expect(perRow).not.toContain('tickets')
    }
  })
})
