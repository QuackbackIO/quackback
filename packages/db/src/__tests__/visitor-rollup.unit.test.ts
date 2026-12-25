import { describe, it, expect } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { Database } from '../client'
import { VISITOR_SURFACES } from '../schema/visitor-analytics'
import { computeTopStats, refreshVisitorAnalytics, VISITOR_PERIODS } from '../visitor-rollup'

describe('visitor-rollup sequential execution and bounded partition queries', () => {
  const dialect = new PgDialect()

  function createMockRollupDb(opts?: { emptyDayStats?: boolean }) {
    let activeExecute = 0
    let maxExecute = 0
    let activeTotal = 0
    let maxTotal = 0
    const executedSql: string[] = []

    const yieldTick = () => new Promise<void>((resolve) => setTimeout(resolve, 1))

    const mockDb = {
      async execute(query: SQL) {
        activeExecute += 1
        activeTotal += 1
        maxExecute = Math.max(maxExecute, activeExecute)
        maxTotal = Math.max(maxTotal, activeTotal)
        const queryText = dialect.sqlToQuery(query).sql
        executedSql.push(queryText)
        try {
          await yieldTick()
          if (opts?.emptyDayStats && queryText.includes('WITH scoped AS')) {
            return []
          }
          if (queryText.includes('WITH scoped AS')) {
            return [{ surface: 'portal', uniques: 1, pageviews: 2, visits: 1 }]
          }
          return [{ dimension: 'page', label: '/home', visitors: 1 }]
        } finally {
          activeExecute -= 1
          activeTotal -= 1
        }
      },
      insert() {
        return {
          values() {
            return {
              async onConflictDoUpdate() {
                activeTotal += 1
                maxTotal = Math.max(maxTotal, activeTotal)
                try {
                  await yieldTick()
                } finally {
                  activeTotal -= 1
                }
              },
            }
          },
        }
      },
      async transaction(fn: (tx: unknown) => Promise<void>) {
        activeTotal += 1
        maxTotal = Math.max(maxTotal, activeTotal)
        const tx = {
          delete() {
            return {
              async where() {
                await yieldTick()
              },
            }
          },
          insert() {
            return {
              async values() {
                await yieldTick()
              },
            }
          },
        }
        try {
          await fn(tx)
        } finally {
          activeTotal -= 1
        }
      },
    }

    return {
      db: mockDb as unknown as Database,
      executedSql,
      getMaxExecute: () => maxExecute,
      getMaxTotal: () => maxTotal,
    }
  }

  it('bounds computeTopStats queries with occurred_at < toDate::date to prune future partitions', async () => {
    const { db: mockDb, executedSql } = createMockRollupDb()
    await computeTopStats(mockDb, '2026-11-24', '2026-12-03', 'portal')

    expect(executedSql).toHaveLength(1)
    const query = executedSql[0]!
    const matches = query.match(
      /occurred_at >= '2026-11-24'::date AND occurred_at < '2026-12-03'::date/g
    )
    expect(matches).toHaveLength(6)
    expect(query).toContain("AND surface = 'portal'")
  })

  it('runs daily and (period, surface) queries strictly sequentially with utcDay(now, 2) upper bound', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const expectedToDate = '2026-12-03'
    const { db: mockDb, executedSql, getMaxExecute, getMaxTotal } = createMockRollupDb()

    await refreshVisitorAnalytics(mockDb, { now })

    expect(getMaxExecute()).toBe(1)
    expect(getMaxTotal()).toBe(1)

    const expectedTopCount = Object.keys(VISITOR_PERIODS).length * VISITOR_SURFACES.length
    expect(executedSql).toHaveLength(2 + expectedTopCount)

    const topQueries = executedSql.slice(2)
    expect(topQueries).toHaveLength(12)
    for (const q of topQueries) {
      expect(q).toContain(`AND occurred_at < '${expectedToDate}'::date`)
    }
  })

  it('continues past an empty yesterday rollup to finish today and all top-stat snapshots', async () => {
    const now = new Date('2026-12-01T12:00:00.000Z')
    const { db: mockDb, executedSql, getMaxExecute } = createMockRollupDb({ emptyDayStats: true })

    await refreshVisitorAnalytics(mockDb, { now })

    expect(getMaxExecute()).toBe(1)
    expect(executedSql).toHaveLength(
      2 + Object.keys(VISITOR_PERIODS).length * VISITOR_SURFACES.length
    )
  })
})
