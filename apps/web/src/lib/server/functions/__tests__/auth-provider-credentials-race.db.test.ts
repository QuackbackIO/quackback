/**
 * Real-Postgres proof that removing a provider's credentials and turning off
 * another sign-in method at the same moment never leave the workspace with none.
 *
 * The credentials delete removes the credentials and turns the provider off in
 * one transaction, judged under the settings row lock. A delete refused for
 * being the last method keeps them.
 *
 * Runs against copies of `settings`, `integration_platform_credentials` and
 * `identity_provider` in a schema of this suite's own, so the racing
 * connections see only this suite's rows.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `auth_cred_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
// The caches live outside this suite's schema.
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/config-file/managed-guard', () => ({ assertNotManaged: vi.fn() }))
vi.mock('@/lib/server/auth', () => ({ resetAuth: vi.fn() }))
vi.mock('@/lib/server/auth/index', () => ({ resetAuth: vi.fn() }))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(async () => ({
    user: { id: 'user_admin', email: 'admin@example.com' },
    principal: { id: 'principal_admin', role: 'admin' },
  })),
}))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: vi.fn(async () => {}) }))
vi.mock('@/lib/server/audit/audit-event', () => ({ recordAuditEvent: vi.fn(async () => {}) }))
// Identity providers, plan limits and outbound email are out of scope here:
// the only methods in play are the password and the one social provider.
vi.mock('@/lib/server/domains/settings/identity-providers.service', () => ({
  listIdentityProviders: vi.fn(async () => []),
}))
vi.mock('@/lib/server/auth/registered-providers', () => ({ isSsoLive: vi.fn(async () => false) }))
vi.mock('@quackback/email', () => ({ isEmailConfigured: () => false }))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/server/domains/platform-credentials/platform-credential.service')
  >('@/lib/server/domains/platform-credentials/platform-credential.service')
  const { db, integrationPlatformCredentials } = await import('@/lib/server/db')
  return {
    ...actual,
    // Read straight from this suite's table, past the shared cache.
    getConfiguredIntegrationTypes: async () =>
      new Set(
        (await db.select().from(integrationPlatformCredentials)).map((r) => r.integrationType)
      ),
  }
})

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { db, integrationPlatformCredentials, settings, sql } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { AuthConfig } from '@/lib/shared/types/settings'
import { deleteAuthProviderCredentialsFn } from '../auth-provider-credentials'
import { updateAuthConfigFn } from '../settings'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${suite.schema}`)
  for (const table of ['settings', 'integration_platform_credentials', 'identity_provider']) {
    await admin.unsafe(`create table ${suite.schema}.${table} (like public.${table} including all)`)
  }
  pool = postgres(url, {
    max: 6,
    onnotice: () => {},
    connection: { search_path: `${suite.schema}, public` },
  })
  suite.db = createDbFromSql(pool)
  await db.select().from(settings).limit(0)
  await db.select().from(integrationPlatformCredentials).limit(0)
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
  const deadline = Date.now() + 15_000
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
 * Starts `first` while another session holds the settings row and waits until
 * it queues for the lock; then starts `second`, waits until it queues too, and
 * lets both through in that order.
 */
async function raceBehindLock(
  first: () => Promise<unknown>,
  second: () => Promise<unknown>
): Promise<PromiseSettledResult<unknown>[]> {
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
  const racing: Promise<unknown>[] = []
  try {
    racing.push(first())
    await waitForBlockedBy(pid, 1)
    racing.push(second())
    // The second call may reach the row lock only after other work, so it
    // waits for the row if it gets there before the release.
    await Promise.race([waitForBlockedBy(pid, 2), new Promise((r) => setTimeout(r, 1500))])
  } finally {
    release()
    await holding
  }
  return Promise.allSettled(racing)
}

async function storedOauth(): Promise<NonNullable<AuthConfig['oauth']>> {
  const [row] = await db.select({ authConfig: settings.authConfig }).from(settings)
  return JSON.parse(row.authConfig ?? '{}').oauth ?? {}
}

async function githubCredentialsSaved(): Promise<boolean> {
  const rows = await db.select().from(integrationPlatformCredentials)
  return rows.some((r) => r.integrationType === 'auth_github')
}

async function seed(oauth: AuthConfig['oauth']) {
  await db.delete(integrationPlatformCredentials)
  await db.delete(settings)
  await db.insert(settings).values({
    name: 'Race',
    slug: 'race',
    createdAt: new Date(),
    authConfig: JSON.stringify({ oauth, openSignup: false }),
  })
  await db.insert(integrationPlatformCredentials).values({
    integrationType: 'auth_github',
    secrets: 'unused',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as typeof integrationPlatformCredentials.$inferInsert)
}

/** Password on, or GitHub on with its credentials saved. */
async function workingMethods(): Promise<number> {
  const oauth = await storedOauth()
  return [
    oauth.password !== false,
    oauth.github === true && (await githubCredentialsSaved()),
  ].filter(Boolean).length
}

const turnPasswordOff = () => updateAuthConfigFn({ data: { oauth: { password: false } } })
const removeGithubCredentials = () =>
  deleteAuthProviderCredentialsFn({ data: { credentialType: 'auth_github' } })

beforeEach(() => vi.clearAllMocks())

describe.skipIf(!available)('credentials removal and a sign-in method switched off at once', () => {
  it('keeps one method when the password goes off first', async () => {
    await seed({ password: true, github: true })

    const results = await raceBehindLock(turnPasswordOff, removeGithubCredentials)

    expect(await workingMethods()).toBeGreaterThanOrEqual(1)
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await githubCredentialsSaved()).toBe(true)
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect((refused.reason as { code?: string }).code).toBe('LAST_SIGN_IN_METHOD')
  })

  it('keeps one method when the credentials go first', async () => {
    await seed({ password: true, github: true })

    const results = await raceBehindLock(removeGithubCredentials, turnPasswordOff)

    expect(await workingMethods()).toBeGreaterThanOrEqual(1)
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect((refused.reason as { code?: string }).code).toBe('LAST_SIGN_IN_METHOD')
  })

  it('keeps the credentials when the removal is refused for being the last method', async () => {
    await seed({ password: false, github: true })

    await expect(removeGithubCredentials()).rejects.toMatchObject({ code: 'LAST_SIGN_IN_METHOD' })

    expect(await githubCredentialsSaved()).toBe(true)
    expect((await storedOauth()).github).toBe(true)
  })

  it('removes the credentials and turns the method off when another remains', async () => {
    await seed({ password: true, github: true })

    await removeGithubCredentials()

    expect(await githubCredentialsSaved()).toBe(false)
    expect((await storedOauth()).github).toBe(false)
  })
})
