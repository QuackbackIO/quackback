import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf, it, vi } from 'vitest'
import { createDbFromSql } from '@quackback/db/client'
import {
  BUNDLED_MIGRATIONS,
  latestBundledVersion,
  readAppliedLedger,
} from '@quackback/db/schema-version'
import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
} from '@/lib/server/__tests__/workspace-scope'
import {
  claimOwnDatabase,
  createOwnDatabase,
  dropOwnDatabase,
  OWN_DATABASE_TIMEOUT_MS,
  type OwnDatabase,
} from '@/lib/server/jobs/__tests__/own-database'
import { acquireWorkspacePool, closeAllWorkspacePools } from '@/lib/server/workspaces/pool-cache'
import type { WorkspaceDescriptor } from '@/lib/server/workspaces/registry'
import { sealSecretKeyCanary } from '@/lib/server/workspaces/vendor/fleet-secrets'
import { workspaceAppSecretVariable } from '@/lib/server/workspaces/vendor/workspace-secret-resolution'
import { clearWorkspaceSecretsCache } from '@/lib/server/workspaces/workspace-secrets'
import { type migrateDirect, migrateWorkspace, planWorkspace, runReconcilePass } from '../migrator'
import { __setControlDbForTests, ensureSchemaStateRow } from '../schema-state'

const listed: WorkspaceDescriptor[] = []
vi.mock('@/lib/server/workspaces/resolver', () => ({
  listServedWorkspaces: async () => ({ workspaces: listed, refused: [], withheld: false }),
}))

const errors = vi.hoisted(() => [] as unknown[])
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/logger')>()
  const logger = actual.createLogger({
    level: 'error',
    destination: { write: (line) => void errors.push(JSON.parse(line)) },
  })
  return { ...actual, logger }
})

function expectLogged(workspaceKey: string, err: object) {
  expect(errors).toContainEqual(
    expect.objectContaining({
      component: 'fleet-migrator',
      workspaceKey,
      err: expect.objectContaining(err),
    })
  )
}

function database(label: string) {
  const own = claimOwnDatabase(label)
  process.env.DATABASE_URL = own.shared
  return own
}

const first = database('migration_first')
const second = database('migration_second')
const a = postgres(first.url, { max: 1, onnotice: () => {} })
const b = postgres(second.url, { max: 1, onnotice: () => {} })

function address(own: OwnDatabase) {
  const url = new URL(own.url)
  url.password = ''
  return url.toString()
}

function workspace(own: OwnDatabase, direct = own) {
  const record = makeWorkspaceDescriptor(own.name, { storage: { credentialRef: undefined } })
  const variable = workspaceAppSecretVariable(own.name)
  vi.stubEnv(variable, makeWorkspaceSecrets(own.name).secretKey)
  record.secrets.appSecretsRef = `env://${variable}`
  record.database.pooledUrl = address(own)
  record.database.directUrl = address(direct)
  return record
}

async function stamp(sql: postgres.Sql, own: OwnDatabase) {
  const { workspaceKey, fingerprint } = workspace(own)
  const canary = sealSecretKeyCanary(makeWorkspaceSecrets(workspaceKey).secretKey, workspaceKey)
  await sql`DELETE FROM settings`
  await sql`INSERT INTO settings (id, name, slug, created_at, cloud_workspace_key, cloud_secret_canary)
            VALUES (${fingerprint.expectedSelfReportedWorkspaceId}, 'Test', 'test', now(), ${workspaceKey}, ${canary})`
}

// Every migration from here on is unapplied at the start of each test.
const firstUnapplied = BUNDLED_MIGRATIONS.findIndex((e) => e.tag === '0377_team_invite_sends')

async function behind(sql: postgres.Sql) {
  await sql`DROP TABLE IF EXISTS team_invite_sends`
  const { when } = BUNDLED_MIGRATIONS[firstUnapplied]!
  await sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at >= ${when}`
}

async function snapshot(sql: postgres.Sql) {
  return {
    ledger: await sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY id`,
    schema: await sql`SELECT c.relname, c.relkind, i.indisvalid FROM pg_class c
                      LEFT JOIN pg_index i ON i.indexrelid = c.oid
                      WHERE c.relnamespace = 'public'::regnamespace ORDER BY c.relname`,
  }
}

async function expectMigrated(sql: postgres.Sql) {
  expect((await readAppliedLedger(sql)).count).toBe(BUNDLED_MIGRATIONS.length)
  expect(await sql`SELECT 1 FROM team_invite_sends LIMIT 1`).toHaveLength(0)
}

beforeAll(async () => {
  await createOwnDatabase(first)
  await createOwnDatabase(second)
}, OWN_DATABASE_TIMEOUT_MS)

beforeEach(async () => {
  errors.length = 0
  vi.stubEnv('BASE_URL', 'http://localhost:3000')
  vi.stubEnv('SECRET_KEY', 'a'.repeat(64))
  vi.stubEnv('QUACKBACK_TENANT_SECRET_DB', decodeURIComponent(new URL(first.url).password))
  await stamp(a, first)
  await stamp(b, second)
  await behind(a)
  await behind(b)
})

afterEach(async () => {
  await closeAllWorkspacePools()
  clearWorkspaceSecretsCache()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  __setControlDbForTests(null)
  await a.end()
  await b.end()
  await dropOwnDatabase(second)
  await dropOwnDatabase(first)
}, OWN_DATABASE_TIMEOUT_MS)

it('requires a verifier for direct migrations', () => {
  expectTypeOf<Parameters<typeof migrateDirect>[2]>().toExtend<{ verifyIdentity: unknown }>()
})

it('refuses checkout catch-up on another workspace before changing its ledger or schema', async () => {
  const before = await snapshot(b)
  const refusal = await acquireWorkspacePool(workspace(first, second)).then(
    () => null,
    (err: unknown) => err
  )
  expect.soft(await snapshot(b)).toEqual(before)
  expect(refusal).toMatchObject({ code: 'self_reported_workspace_id_mismatch' })
})

it('catches up the right workspace and skips the direct connection once current', async () => {
  await acquireWorkspacePool(workspace(first))
  await expectMigrated(a)
  await closeAllWorkspacePools()
  const current = workspace(first)
  const unreachable = new URL(current.database.directUrl)
  unreachable.port = '1'
  current.database.directUrl = unreachable.toString()
  await acquireWorkspacePool(current)
})

it('refuses a different catalog on checkout even when it carries the same stamp and key', async () => {
  await stamp(b, first)
  const before = await snapshot(b)
  await expect(acquireWorkspacePool(workspace(first, second))).rejects.toMatchObject({
    code: 'catalog_name_mismatch',
  })
  expect(await snapshot(b)).toEqual(before)
})

it('checks the migration session before truncating a gap or taking the lock', async () => {
  // The ledger probe uses explicit connection fields. The runner also receives
  // the URL's search path, so it can see a different settings row.
  await b`CREATE SCHEMA alternate`
  await b`CREATE TABLE alternate.settings AS TABLE settings`
  await b`UPDATE alternate.settings SET cloud_workspace_key = ${first.name}`
  await b`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${BUNDLED_MIGRATIONS[firstUnapplied - 2]!.when}`
  const url = new URL(second.url)
  url.searchParams.set('search_path', 'alternate,public')
  const before = await snapshot(b)
  const steps: string[] = []
  const result = await migrateWorkspace(workspace(second), {
    directConnectionString: url.toString(),
    onStep: (step) => steps.push(step),
  })
  expect.soft(await snapshot(b)).toEqual(before)
  expect(steps).not.toContain('lock')
  expect(result.detail).toContain('stamp_workspace_key_mismatch')
  await b`DROP SCHEMA alternate CASCADE`
  expect((await migrateWorkspace(workspace(second))).code).toBe('healed_ledger_gap')
})

it('keeps an unavailable identity probe as a generic refusal for plans and runs', async () => {
  await b`ALTER TABLE settings RENAME TO original_settings`
  try {
    await b`CREATE VIEW settings AS SELECT * FROM original_settings WHERE pg_terminate_backend(pg_backend_pid())`
    const record = workspace(second)
    const result = await migrateWorkspace(record)
    expect(result.code).toBe('refused_identity')
    expect(result.detail).toContain('identity_read_failed')
    expect((await planWorkspace(record)).refusal).toBe(result.detail)
  } finally {
    await b`DROP VIEW IF EXISTS settings`
    await b`ALTER TABLE original_settings RENAME TO settings`
  }
})

it.each(['fleet', 'checkout', 'too many connections'])(
  'treats an unavailable work connection as a migration failure (%s)',
  async (scenario) => {
    // Only the work session uses the search path from the direct URL.
    const record = workspace(second)
    const url = new URL(record.database.directUrl)
    url.searchParams.set('search_path', 'unavailable,public')
    record.database.directUrl = url.toString()
    await b`CREATE SCHEMA unavailable`
    try {
      if (scenario === 'too many connections') {
        await b`CREATE FUNCTION unavailable.busy() RETURNS boolean LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'test connection limit' USING ERRCODE = '53300'; END $$`
        await b`CREATE VIEW unavailable.settings AS SELECT * FROM public.settings WHERE unavailable.busy()`
      } else {
        await b`CREATE VIEW unavailable.settings AS SELECT * FROM public.settings
                WHERE pg_terminate_backend(pg_backend_pid())`
      }
      const before = await snapshot(b)
      if (scenario === 'checkout') {
        await expect(acquireWorkspacePool(record)).rejects.toMatchObject({
          code: 'schema_below_floor',
        })
      } else {
        const result = await migrateWorkspace(record)
        expect(result.code).toBe('migration_failed')
        expect(result.detail).toBe('The database was unavailable during migration')
      }
      expectLogged(second.name, {
        code:
          scenario === 'too many connections'
            ? '53300'
            : expect.stringMatching(/^(57P01|CONNECTION_CLOSED)$/),
      })
      expect(await snapshot(b)).toEqual(before)
    } finally {
      await b`DROP SCHEMA unavailable CASCADE`
    }
  }
)

it('refuses a current database belonging to another workspace', async () => {
  expect((await migrateWorkspace(workspace(second))).ok).toBe(true)
  await expectMigrated(b)
  const record = workspace(first, second)
  const plan = await planWorkspace(record)
  const result = await migrateWorkspace(record)
  expect(result.code).toBe('refused_identity')
  expect(result.detail).toContain('self_reported_workspace_id_mismatch')
  expect(plan.refusal).toBe(result.detail)
})

it('returns a refusal when the identity query cannot read the settings row', async () => {
  await b`ALTER TABLE settings RENAME COLUMN metadata TO unreadable_metadata`
  try {
    const before = await snapshot(b)
    const result = await migrateWorkspace(workspace(second))
    expect(result.code).toBe('refused_identity')
    expect(result.detail).toContain('identity_read_failed')
    expectLogged(second.name, { code: '42703' })
    expect(await snapshot(b)).toEqual(before)
  } finally {
    await b`ALTER TABLE settings RENAME COLUMN unreadable_metadata TO metadata`
  }
})

it('refuses a workspace whose key cannot be resolved', async () => {
  const record = workspace(second)
  vi.stubEnv(workspaceAppSecretVariable(second.name), undefined)
  const before = await snapshot(b)
  const result = await migrateWorkspace(record)
  expect(result.code).toBe('refused_identity')
  expect(result.detail).toContain('app_secret_unresolvable')
  expectLogged(second.name, { code: 'app_secret_unresolvable' })
  expect(await snapshot(b)).toEqual(before)
})

it('refuses the wrong stamp before healing an invalid index', async () => {
  const record = workspace(first, second)
  await b`UPDATE settings SET id = ${record.fingerprint.expectedSelfReportedWorkspaceId}`
  await b`CREATE TABLE index_test AS SELECT 1 AS n UNION ALL SELECT 1`
  await expect(
    b`CREATE UNIQUE INDEX CONCURRENTLY invalid_test_idx ON index_test (n)`
  ).rejects.toMatchObject({ code: '23505' })
  const before = await snapshot(b)
  const outcome = await migrateWorkspace(record)
  expect(await snapshot(b)).toEqual(before)
  expect(outcome).toMatchObject({
    ok: false,
    code: 'refused_identity',
    after: null,
    lastStep: 'preflight',
  })
  expect(outcome.detail).toContain('stamp_workspace_key_mismatch')
  await b`DROP TABLE index_test`
})

it('refuses a key that cannot open existing ciphertext even with a valid canary', async () => {
  await b`INSERT INTO jwks (id, public_key, private_key, created_at)
          VALUES ('test', 'public', '"unreadable"', now())`
  try {
    const before = await snapshot(b)
    expect((await migrateWorkspace(workspace(second))).detail).toContain(
      'secret_key_stored_ciphertext_mismatch'
    )
    expect(await snapshot(b)).toEqual(before)
  } finally {
    await b`DELETE FROM jwks`
  }
})

it('refuses an unstamped settings row and a wrong canary', async () => {
  await b`UPDATE settings SET cloud_workspace_key = NULL`
  const before = await snapshot(b)
  const record = workspace(second)
  expect.soft((await migrateWorkspace(record)).detail).toContain('stamp_missing')
  await b`UPDATE settings SET cloud_workspace_key = ${second.name}, cloud_secret_canary = 'wrong'`
  expect((await migrateWorkspace(record)).detail).toContain('secret_key_canary_mismatch')
  expect(await snapshot(b)).toEqual(before)
})

it('checks a metadata stamp on a schema predating the identity columns', async () => {
  await b`ALTER TABLE settings DROP COLUMN cloud_workspace_key, DROP COLUMN cloud_secret_canary`
  try {
    const before = await snapshot(b)
    for (const [workspaceKey, code] of [
      [first.name, 'stamp_workspace_key_mismatch'],
      [second.name, 'secret_key_canary_missing'],
    ]) {
      const metadata = JSON.stringify({
        cloudTenant: { v: 1, workspaceKey, stampedAt: '2026-01-01' },
      })
      await b`UPDATE settings SET metadata = ${metadata}`
      expect.soft((await migrateWorkspace(workspace(second))).detail).toContain(code)
      expect(await snapshot(b)).toEqual(before)
    }
  } finally {
    await b`ALTER TABLE settings ADD COLUMN cloud_workspace_key text, ADD COLUMN cloud_secret_canary text`
  }
})

it('records a preflight failure and a refusal, releases both leases and migrates the next workspace', async () => {
  // A workspace with a valid metadata stamp can still be served and migrated.
  const metadata = JSON.stringify({
    cloudTenant: { v: 1, workspaceKey: second.name, stampedAt: '2026-01-01' },
  })
  await b`UPDATE settings SET cloud_workspace_key = NULL, metadata = ${metadata}`
  const missingPassword = workspace(first)
  missingPassword.workspaceKey = 'missing_password'
  missingPassword.database.credentialRef = 'env://QUACKBACK_TENANT_SECRET_MISSING'
  vi.stubEnv('QUACKBACK_TENANT_SECRET_MISSING', undefined)
  listed.push(missingPassword, workspace(first, second), workspace(second))
  await a`CREATE TABLE cp_tenant_registry (tenant_id text PRIMARY KEY)`
  await a.unsafe(readFileSync(join(__dirname, 'fixtures/0049_tenant_schema_state.sql'), 'utf8'))
  await a`ALTER TABLE cp_tenant_schema_state RENAME TO cp_workspace_schema_state`
  await a`ALTER TABLE cp_workspace_schema_state RENAME COLUMN tenant_id TO workspace_key`
  __setControlDbForTests(createDbFromSql(a))
  for (const { workspaceKey } of listed) {
    await a`INSERT INTO cp_tenant_registry VALUES (${workspaceKey})`
    await ensureSchemaStateRow({
      workspaceKey,
      targetVersion: latestBundledVersion(),
      maxAttempts: 1,
    })
  }
  const pass = await runReconcilePass({ workerId: 'test', concurrency: 1 })
  expect(pass.outcomes.map((o) => o.code)).toEqual([
    'migration_failed',
    'refused_identity',
    'reconciled',
  ])
  const [failed] =
    await a`SELECT status, lease_token, last_error FROM cp_workspace_schema_state WHERE workspace_key = ${missingPassword.workspaceKey}`
  expect(failed).toMatchObject({ status: 'failed', lease_token: null })
  expect(failed!.last_error).toContain('migration_failed')
  expect(failed!.last_error).not.toContain('QUACKBACK_TENANT_SECRET_MISSING')
  expectLogged(missingPassword.workspaceKey, {
    message: expect.stringContaining('QUACKBACK_TENANT_SECRET_MISSING'),
  })
  const [row] =
    await a`SELECT status, lease_token, current_version, last_error FROM cp_workspace_schema_state WHERE workspace_key = ${first.name}`
  expect(row).toMatchObject({ status: 'failed', lease_token: null, current_version: null })
  expect(row!.last_error).toContain('self_reported_workspace_id_mismatch')
  await expectMigrated(b)
})

it.for(['checkout', 'wrong oid', 'existing data', 'empty', 'extension'])(
  'limits bootstrapping to empty fleet databases with matching placement (%s)',
  { timeout: OWN_DATABASE_TIMEOUT_MS },
  async (scenario, { skip }) => {
    const own = database('migration_fresh')
    const admin = postgres(own.shared, { max: 1 })
    const sql = postgres(own.url, { max: 1 })
    try {
      await admin`CREATE DATABASE ${admin(own.name)}`
      own.created = true
      const record = workspace(own)
      if (scenario === 'checkout') {
        await expect(acquireWorkspacePool(workspace(first, own))).rejects.toMatchObject({
          code: 'settings_row_missing',
        })
        expect((await readAppliedLedger(sql)).count).toBe(0)
        return
      }
      if (scenario === 'wrong oid') {
        record.physical.catalogOid = '0'
        const plan = await planWorkspace(record)
        const result = await migrateWorkspace(record)
        expect(result.detail).toContain('catalog_oid_mismatch')
        expect(plan.refusal).toBe(result.detail)
        expect((await readAppliedLedger(sql)).count).toBe(0)
        return
      }
      const [db] = await sql`SELECT oid::text FROM pg_database WHERE datname = current_database()`
      record.physical.catalogOid = db!.oid
      if (scenario === 'existing data') {
        await sql`CREATE TABLE existing_data AS SELECT 1 AS n`
        expect((await migrateWorkspace(record)).code).toBe('refused_identity')
        expect((await readAppliedLedger(sql)).count).toBe(0)
        return
      }
      if (scenario === 'extension') {
        const available =
          await sql`SELECT 1 FROM pg_available_extensions WHERE name = 'pg_stat_statements'`
        if (!available.length) skip()
        await sql`CREATE EXTENSION pg_stat_statements`
      }
      expect((await planWorkspace(record)).refusal).toBeNull()
      expect((await migrateWorkspace(record)).code).toBe('reconciled')
      await expectMigrated(sql)
    } finally {
      await sql.end()
      await admin.end()
      await dropOwnDatabase(own)
    }
  }
)
