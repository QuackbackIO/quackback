/**
 * The fleet filter against real Postgres.
 *
 * A registry with rows on two fleets (and one on none): each fleet's directory
 * holds only its own, the single-host lookup answers `other_fleet` for the
 * other fleet's hostnames and `unknown_host` for an unclaimed one, and the
 * listing narrows the same way. Row-fed tests cannot see a wrong WHERE clause;
 * this suite can.
 *
 * A schema of this suite's own stands in for the control database, with the
 * three registry tables reduced to the columns the app reads.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const configState = vi.hoisted(() => ({ controlDatabaseUrl: 'postgresql://unused' }))
vi.mock('@/lib/server/config', () => ({
  config: {
    get controlDatabaseUrl() {
      return configState.controlDatabaseUrl
    },
    workspaceRegistryTtlMs: 30_000,
  },
}))

import {
  __resetDirectoryForTests,
  __setDirectorySqlForTests,
  directoryActive,
  directoryHost,
  directoryStatus,
  directoryWorkspace,
  refreshDirectory,
  stopDirectory,
} from '../directory'
import {
  clustersOf,
  listActiveWorkspaces,
  resolveWorkspaceByHostname,
  resolveWorkspaceById,
} from '../registry'

const schema = `fleet_directory_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

const DDL = `
CREATE TABLE cp_workspace_registry (
  workspace_key text PRIMARY KEY,
  contract_version integer NOT NULL,
  state text NOT NULL,
  state_reason text,
  primary_hostname text NOT NULL,
  base_url text NOT NULL,
  db_pooled_url text NOT NULL,
  db_direct_url text NOT NULL,
  db_name text NOT NULL,
  db_role text NOT NULL,
  db_credential_ref text NOT NULL,
  app_secrets_ref text NOT NULL,
  workspace_id text NOT NULL,
  fingerprint_stamped_at timestamptz NOT NULL,
  storage jsonb NOT NULL,
  email_from text NOT NULL,
  mail_slug text NOT NULL,
  ai_enabled boolean NOT NULL,
  revision bigint NOT NULL,
  pg_database_oid bigint,
  pg_cluster_id text
);
CREATE TABLE cp_workspace_hostnames (
  hostname text PRIMARY KEY,
  workspace_key text NOT NULL REFERENCES cp_workspace_registry(workspace_key),
  kind text NOT NULL,
  redirect_to_hostname text
);
CREATE TABLE cp_workspace_activity (
  workspace_key text PRIMARY KEY,
  last_active_at timestamptz NOT NULL
);
`

let admin: postgres.Sql | null = null
let sql: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  sql = postgres(url, { max: 2, onnotice: () => {}, connection: { search_path: schema } })
  available = true
} catch {
  // Unit-only runs without Postgres skip this integration proof.
}
// CI always has a database. A skip there would be a green run that proved nothing.
if (!available && process.env.CI === 'true') {
  throw new Error('directory.db.test.ts needs a test database in CI, and none was reachable')
}

afterAll(async () => {
  __resetDirectoryForTests()
  await sql?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

async function insertWorkspace(key: string, cluster: string | null, state = 'active') {
  await sql!.unsafe(
    `INSERT INTO cp_workspace_registry VALUES (
       $1, 1, $2, NULL, $3, $4, $5, $6, $1, $1, $7, $8,
       '019fe1ca-596e-7ff7-9edf-feecc2ce41b8', '2026-08-08T14:32:43.928Z',
       jsonb_build_object('provider', 'r2', 'bucket', 'b', 'endpoint', 'https://a.r2.cloudflarestorage.com',
         'region', 'auto', 'forcePathStyle', false, 'publicUrl', $4 || '/api/storage'),
       'Example <noreply@example.com>', $1, false, 1, 4242, $9)`,
    [
      key,
      state,
      `${key}.example.com`,
      `https://${key}.example.com`,
      `postgresql://${key}@pooler.example.com/${key}?sslmode=require`,
      `postgresql://${key}@db.example.com/${key}?sslmode=require`,
      `sealed+aead://v1/${key}/db/AAAAAAAAAAAAAAAA`,
      `derived+hkdf://v1/${key}/app-secrets`,
      cluster,
    ]
  )
  await sql!.unsafe(`INSERT INTO cp_workspace_hostnames VALUES ($1, $2, 'primary', NULL)`, [
    `${key}.example.com`,
    key,
  ])
}

describe.skipIf(!available)('fleet filtering (real Postgres)', () => {
  beforeAll(async () => {
    await sql!.unsafe(DDL)
    await insertWorkspace('wsa1', 'fleet-a')
    await insertWorkspace('wsa2', 'fleet-a', 'suspended')
    await insertWorkspace('wsb1', 'fleet-b')
    await insertWorkspace('wsnone', null)
    await sql!.unsafe(`INSERT INTO cp_workspace_activity VALUES ('wsa1', '2026-12-01T00:00:00Z')`)
  })

  beforeEach(() => {
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    __resetDirectoryForTests()
    __setDirectorySqlForTests(sql)
  })

  it('gives each fleet a directory of only its own rows', async () => {
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    await refreshDirectory()
    expect(directoryHost('wsa1.example.com')).toMatchObject({ kind: 'ok' })
    expect(directoryHost('wsa2.example.com')).toMatchObject({ kind: 'suspended' })
    expect(directoryHost('wsb1.example.com')).toBeUndefined()
    expect(directoryHost('wsnone.example.com')).toBeUndefined()
    expect(directoryActive()?.workspaces.map((w) => w.workspaceKey)).toEqual(['wsa1'])
    expect(directoryActive()?.workspaces[0]?.lastActiveAt).toEqual(new Date('2026-12-01T00:00:00Z'))

    __resetDirectoryForTests()
    __setDirectorySqlForTests(sql)
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-b')
    await refreshDirectory()
    expect(directoryWorkspace('wsb1')).toMatchObject({ kind: 'ok' })
    expect(directoryWorkspace('wsa1')).toBeUndefined()
  })

  it('answers other_fleet for another fleet’s host, unknown_host for nobody’s', async () => {
    expect(await resolveWorkspaceByHostname('wsa1.example.com', sql!, 'fleet-a')).toMatchObject({
      kind: 'ok',
    })
    expect(await resolveWorkspaceByHostname('wsb1.example.com', sql!, 'fleet-a')).toEqual({
      kind: 'other_fleet',
      workspaceKey: 'wsb1',
      hostname: 'wsb1.example.com',
    })
    // A row that names no fleet is not this fleet's either.
    expect(await resolveWorkspaceByHostname('wsnone.example.com', sql!, 'fleet-a')).toMatchObject({
      kind: 'other_fleet',
    })
    expect(await resolveWorkspaceByHostname('nobody.example.com', sql!, 'fleet-a')).toEqual({
      kind: 'unknown_host',
      hostname: 'nobody.example.com',
    })
    expect(await resolveWorkspaceById('wsb1', sql!, 'fleet-a')).toMatchObject({
      kind: 'other_fleet',
    })
    // Without a fleet id every row is readable, as before fleets existed.
    expect(await resolveWorkspaceByHostname('wsb1.example.com', sql!)).toMatchObject({ kind: 'ok' })
  })

  it('narrows the listing to one fleet, and lists everything without one', async () => {
    const a = await listActiveWorkspaces(sql!, 'fleet-a')
    expect(a.workspaces.map((w) => w.workspaceKey)).toEqual(['wsa1'])
    const all = await listActiveWorkspaces(sql!)
    expect(all.workspaces.map((w) => w.workspaceKey)).toEqual(['wsa1', 'wsb1', 'wsnone'])
  })

  it('loads through its own one-connection handle on a cold start', async () => {
    // Every other case injects a handle. This one lets the directory build its
    // own, so a driver that needed a second connection mid-transaction (a type
    // lookup for the text[] column, say) would show up here as a pull that
    // never loads rather than in production as readiness that never passes.
    __resetDirectoryForTests()
    const base = new URL(process.env.DATABASE_URL!)
    base.searchParams.set('search_path', schema)
    configState.controlDatabaseUrl = base.toString()
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      await refreshDirectory()
      expect(directoryStatus()).toMatchObject({ loaded: true, ready: true, workspaces: 2 })
      expect(directoryHost('wsa1.example.com')).toMatchObject({ kind: 'ok' })
    } finally {
      await stopDirectory()
    }
  })

  it('counts the clusters the active, valid rows name', async () => {
    // wsa1 (fleet-a) and wsb1 (fleet-b); wsnone names none.
    const { workspaces } = await listActiveWorkspaces(sql!)
    expect(clustersOf(workspaces)).toBe(2)
  })
})
