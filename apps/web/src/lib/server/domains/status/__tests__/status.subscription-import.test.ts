/** The SQL behavior is covered separately in status.subscription.db.test.ts.
 * Pin bounded database round trips even on a full five-thousand-row file. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const calls = vi.hoisted(() => ({
  execute: vi.fn(),
  lookup: vi.fn(),
  active: vi.fn(),
  blocked: vi.fn(),
  values: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxStatusSubscribers: null }),
}))
vi.mock('@/lib/server/db', async (original) => {
  const real = await original<typeof import('@/lib/server/db')>()
  const tx = {
    execute: calls.execute,
    select: () => ({
      from: (table: unknown) => ({
        innerJoin: () => ({
          where: () => (table === real.user ? { orderBy: calls.lookup } : calls.blocked()),
        }),
        where: calls.active,
      }),
    }),
    insert: () => ({
      values: (payload: unknown) => {
        calls.values(payload)
        return { onConflictDoNothing: async () => [] }
      },
    }),
  }
  return {
    ...real,
    db: { transaction: async (run: (client: unknown) => Promise<unknown>) => run(tx) },
  }
})
import { importStatusSubscribersFromEmails } from '../status.subscription'

function person(i: number) {
  return { email: 'reader' + i + '@example.test', principalId: 'principal_' + i, kind: 'user' }
}
function matched(...ids: number[]) {
  const rows = ids.map(person)
  calls.lookup.mockResolvedValue(rows)
  calls.active.mockResolvedValue(rows)
}
beforeEach(() => {
  vi.clearAllMocks()
  calls.blocked.mockResolvedValue([])
  matched(1)
})

describe('status subscriber batch', () => {
  it('does not serialize uncapped imports or do a lookup per address', async () => {
    const ids = Array.from({ length: 5000 }, (_, i) => i)
    matched(...ids)
    const result = await importStatusSubscribersFromEmails(ids.map((i) => person(i).email))
    expect(result).toEqual({ total: 5000, imported: 5000, skipped: 0, optedOut: 0 })
    expect(calls.execute).not.toHaveBeenCalled()
    for (const fn of [calls.lookup, calls.blocked, calls.active, calls.values])
      expect(fn).toHaveBeenCalledTimes(1)
    expect(calls.values.mock.calls[0]![0]).toHaveLength(5000)
  })
  it('subscribes known emails with the csv_import source', async () => {
    await importStatusSubscribersFromEmails([person(1).email])
    expect(calls.values).toHaveBeenCalledWith([
      { principalId: 'principal_1', source: 'csv_import', scope: 'page', componentIds: [] },
    ])
  })
  it('skips unknown and ambiguous accounts without creating them', async () => {
    calls.lookup.mockResolvedValue([person(1), { ...person(1), principalId: 'other' }])
    expect(await importStatusSubscribersFromEmails([person(1).email, person(3).email])).toEqual({
      total: 2,
      imported: 0,
      skipped: 2,
      optedOut: 0,
    })
    expect(calls.values).not.toHaveBeenCalled()
  })
  it('separates unmatched accounts, prior contact opt-outs and existing unsubscribes', async () => {
    matched(1, 2, 3)
    calls.blocked.mockResolvedValue([person(3)])
    calls.active.mockResolvedValue([person(1)])
    const batch = [1, 2, 3, 4].map((i) => person(i).email)
    expect(await importStatusSubscribersFromEmails(batch)).toEqual({
      total: 4,
      imported: 1,
      skipped: 1,
      optedOut: 2,
    })
    expect(calls.values.mock.calls[0]![0]).toHaveLength(2)
  })
  it('normalizes case and whitespace before matching', async () => {
    const email = person(1).email
    expect(
      await importStatusSubscribersFromEmails([' ' + email.toUpperCase(), email, ' '])
    ).toEqual({ imported: 1, skipped: 0, optedOut: 0, total: 1 })
    expect(calls.lookup).toHaveBeenCalledTimes(1)
  })
})
