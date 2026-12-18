/**
 * Real-Postgres proof that two identical email switch changes made at once
 * change the switch once and audit it once: the state a change starts from is
 * read under the settings row lock, never before it.
 *
 * Runs against copies of `settings` and `audit_log` in a schema of this
 * suite's own, so the racing connections see only this suite's rows.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `email_switch_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
import { auditLog, db, eq, settings, sql } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { setEmailPurposeOn } from '../settings.email-switches'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${suite.schema}`)
  for (const table of ['settings', 'audit_log']) {
    await admin.unsafe(`create table ${suite.schema}.${table} (like public.${table} including all)`)
  }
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

const caller = {
  holds: (p: PermissionKey) => p === PERMISSIONS.SETTINGS_MANAGE,
  auditActor: { email: 'admin@acme.test', type: 'user' as const },
}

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

describe.skipIf(!available)('email switch changes at once (real Postgres)', () => {
  it('audits two identical changes made at once only once', async () => {
    await db.delete(settings)
    await db
      .insert(settings)
      .values({ name: 'Race', slug: 'race', createdAt: new Date(), metadata: null })

    // Hold the row so both changes have started before either can commit.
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
      setEmailPurposeOn(caller, { purposeId: 'tickets.reply', on: false }),
      setEmailPurposeOn(caller, { purposeId: 'tickets.reply', on: false }),
    ])
    try {
      await waitForBlockedBy(pid, 2)
    } finally {
      release()
      await holding
    }
    const results = await racing

    expect(results.map((r) => r.on)).toEqual([false, false])
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.eventType, 'email.switch.changed'))
    expect(audits).toHaveLength(1)
    const [row] = await db.select({ metadata: settings.metadata }).from(settings)
    expect(JSON.parse(row.metadata ?? '{}')).toEqual({
      emailSettings: { off: { 'tickets.reply': true } },
    })
  })
})
