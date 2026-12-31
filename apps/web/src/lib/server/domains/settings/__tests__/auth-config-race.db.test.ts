/**
 * Real-Postgres proof that two auth-config saves made at once both count: each
 * merges its change onto the row as it stands under the settings row lock, not
 * onto a copy read before the other committed. The config's own rules (and the
 * caller's, such as keeping a sign-in method) are judged on that same merge,
 * so two saves cannot reach together a state each would be refused alone.
 *
 * Runs against a copy of `settings` in a schema of this suite's own, so the
 * racing connections see only this suite's row.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `auth_config_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
vi.mock('@/lib/server/config-file/managed-guard', () => ({ assertNotManaged: vi.fn() }))
vi.mock('@/lib/server/auth', () => ({ resetAuth: vi.fn() }))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { backfillUnifiedSignInMethods } from '@/lib/server/auth/backfill-signin-methods'
import { cacheDel } from '@/lib/server/cache'
import { db, settings, sql, type Transaction } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { AuthConfig } from '@/lib/shared/types/settings'
import { updateAuthConfig, updateDeveloperConfig } from '../settings.service'
import type { UpdateAuthConfigInput } from '../settings.types'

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

/**
 * Starts both saves while another session holds the row, waits until both
 * have read the row and queue for its lock, then lets them through.
 */
async function saveAtOnce<T>(
  saves: Array<() => Promise<T>>,
  during?: (tx: Transaction) => Promise<void>
): Promise<PromiseSettledResult<T>[]> {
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
    await during?.(tx)
  })
  const pid = await holderPid
  const racing = Promise.allSettled(saves.map((save) => save()))
  try {
    await waitForBlockedBy(pid, saves.length)
  } finally {
    release()
    await holding
  }
  return racing
}

async function stored(): Promise<{ config: AuthConfig; version: number }> {
  const [row] = await db
    .select({ authConfig: settings.authConfig, version: settings.authConfigVersion })
    .from(settings)
  return { config: JSON.parse(row.authConfig ?? '{}'), version: row.version }
}

async function seed(config: AuthConfig) {
  await db.delete(settings)
  await db.insert(settings).values({
    name: 'Race',
    slug: 'race',
    createdAt: new Date(),
    authConfig: JSON.stringify(config),
  })
}

beforeEach(() => vi.clearAllMocks())

describe.skipIf(!available)('auth-config saves made at once (real Postgres)', () => {
  it('keeps separate developer toggles saved at once', async () => {
    await seed({ oauth: {}, openSignup: false })

    const results = await saveAtOnce([
      () => updateDeveloperConfig({ mcpEnabled: false }),
      () => updateDeveloperConfig({ personalApiKeysEnabled: false }),
    ])

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    const [row] = await db.select({ config: settings.developerConfig }).from(settings)
    expect(JSON.parse(row.config ?? '{}')).toMatchObject({
      mcpEnabled: false,
      personalApiKeysEnabled: false,
    })
  })

  it('keeps an auth change committed while the sign-in backfill waits', async () => {
    const oauth = { password: false }
    await seed({ oauth, openSignup: true })

    const [result] = await saveAtOnce(
      [() => db.transaction((tx) => backfillUnifiedSignInMethods(tx))],
      async (tx) => {
        await tx.update(settings).set({ authConfig: JSON.stringify({ oauth, openSignup: false }) })
      }
    )

    expect(result.status).toBe('fulfilled')
    expect((await stored()).config).toMatchObject({
      openSignup: false,
      oauth: { password: false, magicLink: true },
    })
  })

  it('keeps both changes, bumps the version for each and drops the settings cache', async () => {
    await seed({ oauth: { password: true, magicLink: false, discord: false }, openSignup: false })
    const { version: before } = await stored()

    const results = await saveAtOnce([
      () => updateAuthConfig({ oauth: { magicLink: true } }),
      () => updateAuthConfig({ oauth: { discord: true } }),
    ])

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    const { config, version } = await stored()
    expect(config.oauth).toMatchObject({ password: true, magicLink: true, discord: true })
    expect(version).toBe(before + 2)
    expect(vi.mocked(cacheDel)).toHaveBeenCalledTimes(2)
  })

  it('refuses the second of two saves that together would leave no sign-in method', async () => {
    await seed({ oauth: { password: true, magicLink: true }, openSignup: false })
    // The caller's rule, as the sign-in methods guard applies it.
    const keepOne = (merged: AuthConfig) => {
      if (merged.oauth?.password === false && merged.oauth?.magicLink !== true) {
        throw new Error('LAST_SIGN_IN_METHOD')
      }
    }
    const save = (oauth: UpdateAuthConfigInput['oauth']) => () =>
      updateAuthConfig({ oauth }, { assertMerged: keepOne })

    const results = await saveAtOnce([save({ password: false }), save({ magicLink: false })])

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(String(refused.reason)).toMatch(/LAST_SIGN_IN_METHOD/)
    const { config } = await stored()
    expect([config.oauth?.password, config.oauth?.magicLink].filter(Boolean)).toHaveLength(1)
  })

  it('refuses the second of two saves that together would require two-factor with no password', async () => {
    await seed({ oauth: { password: true }, openSignup: false })

    const results = await saveAtOnce([
      () => updateAuthConfig({ oauth: { password: false } }),
      () => updateAuthConfig({ twoFactor: { required: true } }),
    ])

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(String((refused.reason as { code?: string }).code ?? refused.reason)).toMatch(
      /TWO_FACTOR_REQUIRES_PASSWORD/
    )
    const { config } = await stored()
    expect(config.twoFactor?.required === true && config.oauth?.password === false).toBe(false)
  })
})
