/**
 * A background index build checks that its direct connection reached the
 * workspace's own database, and builds on the session it checked.
 *
 * Real Postgres, on a database of this suite's own: `CREATE INDEX CONCURRENTLY`
 * waits for every older transaction in its database, so on the shared test
 * database it would wait on whatever other suites hold open.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
  workspaceUuidFor,
} from '@/lib/server/__tests__/workspace-scope'
import { resetConfig } from '@/lib/server/config'
import {
  OWN_DATABASE_TIMEOUT_MS,
  createOwnDatabase,
  dropOwnDatabase,
} from '@/lib/server/jobs/__tests__/own-database'
import { claimById, enqueueJob } from '@/lib/server/jobs/job-queue'
import { runJob } from '@/lib/server/jobs/runner'
import {
  acquireWorkspacePool,
  closeAllWorkspacePools,
  openWorkspaceDirectPool,
} from '@/lib/server/workspaces/pool-cache'
import { sealSecretKeyCanary } from '@/lib/server/workspaces/vendor/fleet-secrets'
import { workspaceAppSecretVariable } from '@/lib/server/workspaces/vendor/workspace-secret-resolution'
import {
  createWorkspaceScope,
  runWithWorkspaceScope,
} from '@/lib/server/workspaces/workspace-context'
import { __setDeferredIndexSpecsForTests, buildDeferredIndex } from '../deferred-indexes'

const own = await vi.hoisted(async () => {
  const { claimOwnDatabase } = await import('@/lib/server/jobs/__tests__/own-database')
  return claimOwnDatabase('index_connection')
})

// Two search paths give each endpoint its own settings row and index catalogue
// entries in one database.
const source = new URL(own.url)
const sql = postgres(source.toString(), { max: 1, onnotice: () => {} })
const owner = `idx_${process.pid}_${Date.now()}`
const other = `${owner}_other`
const application = `${owner}_build`
const spec = {
  name: 'items_value_idx',
  concurrent: true,
  ddl: 'CREATE INDEX CONCURRENTLY items_value_idx ON items (value)',
}

function endpoint(schema: string, direct: boolean): string {
  const url = new URL(source)
  url.password = ''
  url.searchParams.set('search_path', schema)
  if (direct) {
    url.searchParams.set('application_name', application)
    url.searchParams.set('statement_timeout', '5s')
    // Even a short driver lifetime must not rotate the socket after verification.
    url.searchParams.set('max_lifetime', '0.001')
    url.searchParams.set('query_timeout', '5')
  }
  return url.toString()
}

function descriptor(target: string) {
  const workspace = makeWorkspaceDescriptor(owner, { storage: { credentialRef: undefined } })
  workspace.database.pooledUrl = endpoint(owner, false)
  workspace.database.directUrl = endpoint(target, true)
  workspace.secrets.appSecretsRef = `env://${workspaceAppSecretVariable(owner)}`
  return workspace
}

async function withDirectEndpoint<T>(target: string, body: () => Promise<T>) {
  const workspace = descriptor(target)
  const pool = await acquireWorkspacePool(workspace)
  const scope = createWorkspaceScope({ workspace, ...pool, origin: 'test' })
  return runWithWorkspaceScope(scope, body)
}

async function expectClosed() {
  await vi.waitFor(async () => {
    const rows = await sql`SELECT pid FROM pg_stat_activity WHERE application_name = ${application}`
    expect(rows).toHaveLength(0)
  })
}

beforeAll(async () => {
  await createOwnDatabase(own)
  vi.stubEnv('BASE_URL', 'http://localhost:3000')
  vi.stubEnv('SECRET_KEY', 'test-secret-key-for-deferred-index-build-0123456789')
  vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
  vi.stubEnv('QUACKBACK_CONTROL_DATABASE_URL', source.toString())
  vi.stubEnv('DATABASE_URL', '')
  vi.stubEnv('QUACKBACK_TENANT_SECRET_DB', decodeURIComponent(source.password) || 'test')
  vi.stubEnv(workspaceAppSecretVariable(owner), makeWorkspaceSecrets(owner).secretKey)
  resetConfig()
  for (const key of [owner, other]) {
    const canary = sealSecretKeyCanary(makeWorkspaceSecrets(key).secretKey, key)
    await sql.unsafe(`CREATE SCHEMA ${key};
      CREATE TABLE ${key}.settings (LIKE public.settings INCLUDING DEFAULTS);
      CREATE TABLE ${key}.items (value int);
      INSERT INTO ${key}.items VALUES (1)`)
    await sql`INSERT INTO ${sql(key)}.settings (id, name, slug, created_at, cloud_workspace_key, cloud_secret_canary)
      VALUES (${workspaceUuidFor(key)}, ${key}, ${key}, now(), ${key}, ${canary})`
  }
  await sql.unsafe(`CREATE TABLE ${owner}.job_queue (LIKE public.job_queue INCLUDING ALL);
    CREATE TABLE ${owner}.kv_store (LIKE public.kv_store INCLUDING ALL)`)
}, OWN_DATABASE_TIMEOUT_MS)

afterAll(async () => {
  await closeAllWorkspacePools()
  await sql.end()
  __setDeferredIndexSpecsForTests(null)
  vi.unstubAllEnvs()
  resetConfig()
  await dropOwnDatabase(own)
}, OWN_DATABASE_TIMEOUT_MS)

describe('a background index on a direct workspace connection', () => {
  it('refuses another workspace before creating its index and closes the connection', async () => {
    __setDeferredIndexSpecsForTests([spec])
    const outcome = await withDirectEndpoint(other, async () => {
      const { jobId } = await enqueueJob({
        queue: 'deferred-index-build',
        payload: { index: spec.name, gen: 1 },
        maxAttempts: 5,
      })
      const job = await claimById(jobId, 60_000)
      if (!job) throw new Error('the build was not claimed')
      return runJob(job)
    })
    await expectClosed()
    const [row] = await sql`SELECT to_regclass(${`${other}.${spec.name}`}) AS index`
    expect.soft(row.index).toBeNull()
    const [job] = await sql`SELECT last_error FROM ${sql(owner)}.job_queue`
    expect.soft(outcome).toBe('retrying')
    expect(job.last_error).toMatch(
      /WorkspaceFingerprintRefusal.*self_reported_workspace_id_mismatch/
    )
  })

  it('builds on the verified session without a statement deadline and closes it', async () => {
    // The prepared identity query is visible only to the backend that ran it.
    await sql.unsafe(`
      CREATE FUNCTION ${owner}.checked_value(v int) RETURNS int IMMUTABLE LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_prepared_statements WHERE statement ILIKE '%FROM settings%') THEN
          RAISE EXCEPTION 'this session did not read the workspace identity';
        END IF;
        IF current_setting('statement_timeout') <> '0' THEN
          RAISE EXCEPTION 'the build still has a statement timeout';
        END IF;
        RETURN v;
      END $$`)
    await withDirectEndpoint(owner, () =>
      buildDeferredIndex({
        ...spec,
        ddl: 'CREATE INDEX CONCURRENTLY items_value_idx ON items (checked_value(value))',
      })
    )
    await expectClosed()
    const [row] =
      await sql`SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${`${owner}.${spec.name}`})`
    expect(row?.indisvalid).toBe(true)
  })

  it('does not replace a lost session during a build', async () => {
    const pool = await openWorkspaceDirectPool(descriptor(owner))
    try {
      expect(pool.sql.options).toMatchObject({
        max: 1,
        prepare: true,
        idle_timeout: 0,
        query_timeout: 0,
        max_lifetime: 0,
      })
      // Driver close() drops the socket but normally leaves the pool reusable.
      await pool.sql.close()
      await expectClosed()
      await expect(pool.sql`SELECT 1`).rejects.toMatchObject({ code: 'CONNECTION_ENDED' })
    } finally {
      await pool.close()
    }
  })

  it('closes the verified connection when the DDL fails', async () => {
    await expect(
      withDirectEndpoint(owner, () =>
        buildDeferredIndex({
          name: 'missing_idx',
          concurrent: true,
          ddl: 'CREATE INDEX CONCURRENTLY missing_idx ON items (missing)',
        })
      )
    ).rejects.toMatchObject({ code: '42703' })
    await expectClosed()
  })

  it('uses DATABASE_URL without a scope for a single workspace', async () => {
    const url = new URL(source)
    url.searchParams.set('search_path', owner)
    url.searchParams.set('application_name', application)
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv('QUACKBACK_TENANCY', 'single')
    resetConfig()
    try {
      await buildDeferredIndex({
        name: 'single_idx',
        concurrent: true,
        ddl: 'CREATE INDEX CONCURRENTLY single_idx ON items (value)',
      })
      await expectClosed()
      const [row] =
        await sql`SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${`${owner}.single_idx`})`
      expect(row?.indisvalid).toBe(true)
    } finally {
      vi.stubEnv('DATABASE_URL', '')
      vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
      resetConfig()
    }
  })
})
