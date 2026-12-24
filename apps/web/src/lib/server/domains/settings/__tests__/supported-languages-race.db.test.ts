/**
 * Real-Postgres proof that two languages added at once cannot both take the
 * plan's last place: each add reads the list under the settings row lock.
 *
 * Runs against a copy of `settings` in a schema of this suite's own, so the
 * racing connections see only this suite's row.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `languages_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
}))

// Domain code imports the global `db`; point it at this suite's schema.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = suite.db as Record<string | symbol, unknown>
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))
vi.mock('@/lib/server/domains/ai/translate-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: () => null,
}))
// The settings cache lives outside this suite's schema.
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => {}),
}))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { db, settings, sql } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { addSupportedLanguage } from '../supported-languages.write'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${suite.schema}`)
  await admin.unsafe(`create table ${suite.schema}.settings (like public.settings including all)`)
  pool = postgres(url, {
    max: 4,
    onnotice: () => {},
    connection: { search_path: `${suite.schema}, public` },
  })
  suite.db = createDbFromSql(pool)
  await db.select().from(settings).limit(0)
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

afterAll(async () => {
  await pool?.end()
  await admin?.unsafe(`drop schema if exists ${suite.schema} cascade`).catch(() => {})
  await admin?.end()
})

/** Wait until `count` sessions queue behind the backend `pid`. */
async function waitForBlockedBy(pid: number, count: number): Promise<void> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const [{ blocked }] = getExecuteRows<{ blocked: number }>(
      await db.execute(sql`
        with recursive waiting(pid) as (
          select pid from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
          union
          select a.pid from pg_stat_activity a join waiting w on w.pid = any(pg_blocking_pids(a.pid))
        )
        select count(*)::int as blocked from waiting
      `)
    )
    if (blocked >= count) return
    if (Date.now() > deadline) throw new Error(`only ${blocked} of ${count} reached the row`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe.skipIf(!available)('languages added at once (real Postgres)', () => {
  it('lets only one take the last place the plan has', async () => {
    await db.delete(settings)
    await db.insert(settings).values({
      name: 'Race',
      slug: 'race',
      createdAt: new Date(),
      tierLimits: JSON.stringify({ maxHelpCenterLocales: 2 }),
    })

    // Hold the row so both adds have started before either can commit.
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let reportPid!: (pid: number) => void
    const holderPid = new Promise<number>((resolve) => (reportPid = resolve))
    const holding = db.transaction(async (tx) => {
      await tx.select({ id: settings.id }).from(settings).limit(1).for('update')
      const [{ pid }] = getExecuteRows<{ pid: number }>(
        await tx.execute(sql`select pg_backend_pid() as pid`)
      )
      reportPid(pid)
      await released
    })
    const pid = await holderPid

    const racing = Promise.allSettled([addSupportedLanguage('de'), addSupportedLanguage('fr')])
    await waitForBlockedBy(pid, 2)
    release()
    await holding
    const results = await racing

    const refused = results.filter((result) => result.status === 'rejected')
    expect(refused.map(({ reason }) => reason.code)).toEqual(['HC_LOCALE_LIMIT'])
    const [row] = await db
      .select({ helpCenterConfig: settings.helpCenterConfig })
      .from(settings)
      .limit(1)
    expect(JSON.parse(row.helpCenterConfig ?? '{}').locales.additional).toHaveLength(1)
  })
})
