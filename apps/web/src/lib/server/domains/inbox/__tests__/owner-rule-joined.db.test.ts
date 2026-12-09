/**
 * The reads that scan the whole inbox apply the removed-teammate rule through
 * one join on the owner's principal, never a principal lookup per row. A
 * lookup per row inside a count or a sorted list made those reads several
 * times slower on large inboxes and pushed their cost past Postgres's JIT
 * thresholds. Asserted on the SQL each read sends.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Logger } from 'drizzle-orm'
import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { SCOPED_KEYS, seedPerson, type SeededPerson } from '@/lib/server/__tests__/scope-seed'
import type { Actor } from '@/lib/server/policy/types'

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

  it('the waiting count on Home', async () => {
    const queries = await sqlOf(() =>
      getAdminOverview({
        actor: scopedActor(),
        flags: { supportInbox: true, supportTickets: true },
      })
    )
    expectJoined(queries.find((q) => q.startsWith('select count(*) from "conversations"')))
  })
})
