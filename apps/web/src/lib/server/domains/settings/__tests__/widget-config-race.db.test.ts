/**
 * Real-Postgres proof that two widget config saves made at once keep both
 * changes: each save merges into the config as stored under the settings row
 * lock, never into a copy read before the other save committed. (The Widget
 * settings tiles save as they are picked, so a Replies pick and a New updates
 * pick can be in flight together.)
 *
 * Runs against a copy of `settings` in a schema of this suite's own, so the
 * racing connections see only this suite's row.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `widget_config_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
// The settings cache lives outside this suite's schema.
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => {}),
}))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { db, settings, sql } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { updateWidgetConfig } from '../settings.widget'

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

describe.skipIf(!available)('widget config saves at once (real Postgres)', () => {
  it('keeps both changes when two saves to different keys overlap', async () => {
    await db.delete(settings)
    await db.insert(settings).values({
      name: 'Race',
      slug: 'race',
      createdAt: new Date(),
      widgetConfig: JSON.stringify({
        enabled: true,
        messenger: { replyAlerts: 'preview' },
        changelog: { announceOnLauncher: false },
      }),
    })

    // Hold the row so both saves have started before either can commit.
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

    const racing = Promise.all([
      updateWidgetConfig({ messenger: { replyAlerts: 'full' } }),
      updateWidgetConfig({ changelog: { announceOnLauncher: true } }),
    ])
    await waitForBlockedBy(pid, 2)
    release()
    await holding
    await racing

    const [row] = await db.select({ widgetConfig: settings.widgetConfig }).from(settings).limit(1)
    const stored = JSON.parse(row.widgetConfig ?? '{}')
    expect(stored.messenger.replyAlerts).toBe('full')
    expect(stored.changelog.announceOnLauncher).toBe(true)
    expect(stored.enabled).toBe(true)
  })
})
