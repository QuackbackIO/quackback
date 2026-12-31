/**
 * Real-Postgres proof that no write which takes a sign-in method away can
 * race another into leaving the workspace with none.
 *
 * Each pair below is started behind a held settings row lock, in both orders,
 * so the two requests reach the lock together:
 *   - removing GitHub's credentials while it is off, against a save that turns
 *     GitHub on and the password off;
 *   - removing, disabling, or clearing the secret of the identity provider,
 *     against a save that turns the password off.
 * Two three-way races are staged step by step with held row locks: a disable
 * or a secret clear that read the provider as off or absent, while another
 * save turns it on and a third turns the password off.
 * The generic integration-credentials delete must refuse sign-in credentials
 * outright, since it carries no sign-in method check.
 *
 * Runs against copies of the tables involved in a schema of this suite's own,
 * so the racing connections see only this suite's rows.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `signin_lockout_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
// The caches live outside this suite's schema, so every read goes to the table.
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheGet: vi.fn(async () => null),
  cacheSet: vi.fn(async () => {}),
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
    permissions: (await import('@/lib/server/policy/permissions')).permissionsForLegacyRole(
      'admin'
    ),
  })),
}))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: vi.fn(async () => {}) }))
vi.mock('@/lib/server/audit/audit-event', () => ({ recordAuditEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/server/audit/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/audit/log')>()),
  actorFromAuth: () => ({}),
  withAuditEvent: async (_event: unknown, run: () => Promise<unknown>) => run(),
}))
vi.mock('@/lib/server/domains/settings/cloud/entitlements', () => ({
  requireEntitlement: vi.fn(async () => {}),
}))
// Single sign-on is live and a break-glass recovery code exists, so turning
// the password off is refused only when no other method is left.
vi.mock('@/lib/server/auth/registered-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/auth/registered-providers')>()),
  isSsoLive: vi.fn(async () => true),
}))
vi.mock('@/lib/server/auth/recovery-codes-status', () => ({
  hasActiveRecoveryCodes: vi.fn(async () => true),
}))
vi.mock('@quackback/email', () => ({ isEmailConfigured: () => false }))
// The secret-clear path reads only the verified domains (none) and the stored
// sign-in config from the whole workspace settings, so serve just those.
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { db, settings } = await import('@/lib/server/db')
  return {
    ...actual,
    getWorkspaceSettings: async () => {
      const [row] = await db.select({ authConfig: settings.authConfig }).from(settings)
      return { verifiedDomains: [], authConfig: JSON.parse(row?.authConfig ?? '{}') }
    },
  }
})

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import {
  db,
  eq,
  identityProvider,
  integrationPlatformCredentials,
  settings,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { AuthConfig } from '@/lib/shared/types/settings'
import { generateId, type IdentityProviderId } from '@quackback/ids'
import { deleteAuthProviderCredentialsFn } from '../auth-provider-credentials'
import { deletePlatformCredentialsFn } from '../platform-credentials'
import { updateAuthConfigFn } from '../settings'
import { clearSsoClientSecretFn, deleteIdentityProviderFn, upsertIdentityProviderFn } from '../sso'

const TABLES = [
  'settings',
  'integration_platform_credentials',
  'identity_provider',
  'sso_verified_domain',
  'account',
]

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${suite.schema}`)
  for (const table of TABLES) {
    await admin.unsafe(`create table ${suite.schema}.${table} (like public.${table} including all)`)
  }
  pool = postgres(url, {
    max: 8,
    onnotice: () => {},
    connection: { search_path: `${suite.schema}, public` },
  })
  suite.db = createDbFromSql(pool)
  await db.select().from(settings).limit(0)
  await db.select().from(identityProvider).limit(0)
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
    await Promise.race([waitForBlockedBy(pid, 2), new Promise((r) => setTimeout(r, 1500))])
  } finally {
    release()
    await holding
  }
  return Promise.allSettled(racing)
}

/**
 * Opens a transaction that runs `lock` and then holds whatever it locked until
 * released. `locked` settles once `lock` has returned, which for a lock
 * another session holds is only after that session lets go.
 */
async function hold(lock: (tx: Transaction) => Promise<unknown>): Promise<{
  pid: number
  locked: Promise<void>
  release: () => Promise<void>
}> {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  let reportPid!: (pid: number) => void
  const holderPid = new Promise<number>((resolve) => (reportPid = resolve))
  let reportLocked!: () => void
  const locked = new Promise<void>((resolve) => (reportLocked = resolve))
  const holding = db.transaction(async (tx) => {
    const [{ pid }] = getExecuteRows<{ pid: number }>(
      await tx.execute(sql`select pg_backend_pid() as pid`)
    )
    reportPid(pid)
    await lock(tx)
    reportLocked()
    await released
  })
  const pid = await holderPid
  return {
    pid,
    locked,
    release: async () => {
      release()
      await holding
    },
  }
}

const IDP_ID = generateId('idp') as IdentityProviderId

async function seed(input: {
  oauth: AuthConfig['oauth']
  githubCredentials?: boolean
  /** The identity provider with its secret; 'disabled' saves it switched off. */
  provider?: boolean | 'disabled'
  /** Only the identity provider's secret, with no provider row. */
  providerSecretOnly?: boolean
}) {
  for (const table of [...TABLES].reverse()) await db.execute(sql.raw(`delete from ${table}`))
  await db.insert(settings).values({
    name: 'Race',
    slug: 'race',
    createdAt: new Date(),
    authConfig: JSON.stringify({ oauth: input.oauth, openSignup: false }),
  })
  const credential = (integrationType: string) =>
    ({
      integrationType,
      secrets: 'unused',
      createdAt: new Date(),
      updatedAt: new Date(),
    }) as typeof integrationPlatformCredentials.$inferInsert
  if (input.githubCredentials) {
    await db.insert(integrationPlatformCredentials).values(credential('auth_github'))
  }
  if (input.provider) {
    await db.insert(identityProvider).values({
      id: IDP_ID,
      registrationId: 'sso',
      label: 'Company SSO',
      clientId: 'client',
      discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
      enabled: input.provider === true,
    })
  }
  if (input.provider || input.providerSecretOnly) {
    await db.insert(integrationPlatformCredentials).values(credential('auth_sso'))
  }
}

async function storedOauth(): Promise<NonNullable<AuthConfig['oauth']>> {
  const [row] = await db.select({ authConfig: settings.authConfig }).from(settings)
  return JSON.parse(row.authConfig ?? '{}').oauth ?? {}
}

async function credentialTypes(): Promise<Set<string>> {
  const rows = await db.select().from(integrationPlatformCredentials)
  return new Set(rows.map((r) => r.integrationType))
}

/** Password on, GitHub on with its credentials, or the identity provider enabled with its secret. */
async function workingMethods(): Promise<number> {
  const oauth = await storedOauth()
  const types = await credentialTypes()
  const [provider] = await db.select().from(identityProvider)
  return [
    oauth.password !== false,
    oauth.github === true && types.has('auth_github'),
    !!provider?.enabled && types.has(`auth_${provider.registrationId}`),
  ].filter(Boolean).length
}

function expectOneRefusedAsLastMethod(results: PromiseSettledResult<unknown>[]) {
  const reasons = results.map((r) => (r.status === 'rejected' ? r.reason : 'ok'))
  expect(
    results.filter((r) => r.status === 'fulfilled'),
    String(reasons)
  ).toHaveLength(1)
  const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
  expect((refused.reason as { code?: string }).code).toBe('LAST_SIGN_IN_METHOD')
}

const turnPasswordOff = () => updateAuthConfigFn({ data: { oauth: { password: false } } })
const swapPasswordForGithub = () =>
  updateAuthConfigFn({ data: { oauth: { password: false, github: true } } })
const removeGithubCredentials = () =>
  deleteAuthProviderCredentialsFn({ data: { credentialType: 'auth_github' } })
const removeProvider = () => deleteIdentityProviderFn({ data: { id: IDP_ID } })
const disableProvider = () =>
  upsertIdentityProviderFn({
    data: {
      id: IDP_ID,
      registrationId: 'sso',
      label: 'Company SSO',
      clientId: 'client',
      enabled: false,
    },
  })
const clearProviderSecret = () => clearSsoClientSecretFn()
const disableProviderByRegistrationId = () =>
  upsertIdentityProviderFn({
    data: { registrationId: 'sso', label: 'Company SSO', clientId: 'client', enabled: false },
  })
const enableProvider = () =>
  upsertIdentityProviderFn({
    data: {
      id: IDP_ID,
      registrationId: 'sso',
      label: 'Company SSO',
      clientId: 'client',
      enabled: true,
    },
  })

beforeEach(() => vi.clearAllMocks())

describe.skipIf(!available)('sign-in credentials through the integrations delete', () => {
  it('refuses a sign-in provider credential type and keeps the credentials', async () => {
    await seed({ oauth: { password: false, github: true }, githubCredentials: true })

    await expect(
      deletePlatformCredentialsFn({ data: { integrationType: 'auth_github' } })
    ).rejects.toMatchObject({ code: 'UNKNOWN_INTEGRATION_TYPE' })

    expect(await credentialTypes()).toContain('auth_github')
    expect(await workingMethods()).toBe(1)
  })

  it('refuses a type no integration declares', async () => {
    await seed({ oauth: { password: true } })
    await db.insert(integrationPlatformCredentials).values({
      integrationType: 'not_an_integration',
      secrets: 'unused',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as typeof integrationPlatformCredentials.$inferInsert)

    await expect(
      deletePlatformCredentialsFn({ data: { integrationType: 'not_an_integration' } })
    ).rejects.toMatchObject({ code: 'UNKNOWN_INTEGRATION_TYPE' })

    expect(await credentialTypes()).toContain('not_an_integration')
  })
})

describe.skipIf(!available)('removing an off provider credentials while a save turns it on', () => {
  for (const [label, order] of [
    ['save first', [swapPasswordForGithub, removeGithubCredentials]],
    ['removal first', [removeGithubCredentials, swapPasswordForGithub]],
  ] as const) {
    it(`keeps one method (${label})`, async () => {
      await seed({ oauth: { password: true, github: false }, githubCredentials: true })

      const results = await raceBehindLock(order[0], order[1])

      expect(await workingMethods()).toBeGreaterThanOrEqual(1)
      expectOneRefusedAsLastMethod(results)
    })
  }
})

describe.skipIf(!available)('identity provider taken away while the password goes off', () => {
  for (const [name, takeAway] of [
    ['removed', removeProvider],
    ['disabled', disableProvider],
    ['secret cleared', clearProviderSecret],
  ] as const) {
    for (const [label, first] of [
      ['password first', true],
      ['provider first', false],
    ] as const) {
      it(`keeps one method when the provider is ${name} (${label})`, async () => {
        await seed({ oauth: { password: true }, provider: true })

        const results = first
          ? await raceBehindLock(turnPasswordOff, takeAway)
          : await raceBehindLock(takeAway, turnPasswordOff)

        expect(await workingMethods()).toBeGreaterThanOrEqual(1)
        expectOneRefusedAsLastMethod(results)
      })
    }

    it(`still lets the provider be ${name} when the password stays on`, async () => {
      await seed({ oauth: { password: true }, provider: true })

      await takeAway()

      expect(await workingMethods()).toBe(1)
      expect((await storedOauth()).password).not.toBe(false)
    })
  }
})

describe.skipIf(!available)('a provider turned on, then the password turned off', () => {
  for (const [label, disable] of [
    ['by id', disableProvider],
    ['by registration id', disableProviderByRegistrationId],
  ] as const) {
    it(`still refuses a disable that read the provider as off (${label})`, async () => {
      await seed({ oauth: { password: true }, provider: 'disabled' })
      const holders: Array<{ release: () => Promise<void> }> = []
      try {
        // The enable takes the provider row and queues for the settings row.
        const settingsRow = await hold((tx) =>
          tx.select({ id: settings.id }).from(settings).limit(1).for('update')
        )
        holders.push(settingsRow)
        await settingsRow.locked
        const enabling = enableProvider()
        await waitForBlockedBy(settingsRow.pid, 1)
        // Next in line for the provider row after the enable.
        const providerRow = await hold((tx) =>
          tx
            .select({ id: identityProvider.id })
            .from(identityProvider)
            .where(eq(identityProvider.id, IDP_ID))
            .for('update')
        )
        holders.push(providerRow)
        await waitForBlockedBy(settingsRow.pid, 2)
        // The disable reads the provider as off and queues behind both.
        const disabling = disable().then(
          () => 'ok',
          (error: unknown) => error
        )
        await waitForBlockedBy(settingsRow.pid, 3)

        await settingsRow.release()
        await enabling
        await providerRow.locked
        await waitForBlockedBy(providerRow.pid, 1)
        // With the provider on, turning the password off is allowed.
        await turnPasswordOff()
        await providerRow.release()

        expect(await disabling).toMatchObject({ code: 'LAST_SIGN_IN_METHOD' })
        expect(await workingMethods()).toBe(1)
      } finally {
        for (const holder of holders) await holder.release()
      }
    })
  }

  it('still refuses a secret clear that found no provider', async () => {
    await seed({ oauth: { password: true }, providerSecretOnly: true })
    const credentialRow = await hold((tx) =>
      tx
        .select({ id: integrationPlatformCredentials.id })
        .from(integrationPlatformCredentials)
        .where(eq(integrationPlatformCredentials.integrationType, 'auth_sso'))
        .for('update')
    )
    try {
      await credentialRow.locked
      // The clear finds no provider and queues to delete the secret.
      const clearing = clearProviderSecret().then(
        () => 'ok',
        (error: unknown) => error
      )
      await waitForBlockedBy(credentialRow.pid, 1)
      // Another admin adds the provider, switched on; the password then goes off.
      await db.insert(identityProvider).values({
        id: IDP_ID,
        registrationId: 'sso',
        label: 'Company SSO',
        clientId: 'client',
        discoveryUrl: 'https://idp.example.com/.well-known/openid-configuration',
        enabled: true,
      })
      await turnPasswordOff()
      await credentialRow.release()

      expect(await clearing).toMatchObject({ code: 'LAST_SIGN_IN_METHOD' })
      expect(await credentialTypes()).toContain('auth_sso')
      expect(await workingMethods()).toBe(1)
    } finally {
      await credentialRow.release()
    }
  })
})
