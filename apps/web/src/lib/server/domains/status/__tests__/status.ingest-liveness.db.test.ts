/**
 * Ingest liveness in the registry database (a pooled deployment), against
 * real Postgres: a schema of this suite's own stands in for the registry
 * database. Before its migration has created the table, ingest reads as not
 * alive and stamps do nothing; after, it tracks the unbroken run of stamps.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createRegistryIngestLiveness } from '../status.ingest-liveness'

const schema = `ingest_liveness_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

const DDL = `
CREATE TABLE "cp_status_ingest_liveness" (
  "role" text PRIMARY KEY,
  "alive_at" timestamptz NOT NULL,
  "alive_since" timestamptz
);
`

let admin: postgres.Sql | null = null
let scoped: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  scoped = postgres(url, { max: 1, onnotice: () => {}, connection: { search_path: schema } })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

afterAll(async () => {
  await scoped?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

const T0 = Date.UTC(2026, 0, 5, 12, 0, 0)
const at = (ms: number) => new Date(T0 + ms)

describe.skipIf(!available)('ingest liveness in the registry database (real Postgres)', () => {
  it('reads as not alive until the table exists, then follows the run of stamps', async () => {
    const store = createRegistryIngestLiveness(() => scoped!)
    await store.stamp('web', at(0))
    expect(await store.aliveSince(at(0))).toBeNull()

    await scoped!.unsafe(DDL)
    await store.stamp('web', at(0))
    await store.stamp('web', at(15_000))
    expect(await store.aliveSince(at(20_000))).toEqual(at(0))

    // A gap of over 40 s: not alive, then a new run from the next stamp.
    expect(await store.aliveSince(at(60_000))).toBeNull()
    await store.stamp('web', at(60_000))
    expect(await store.aliveSince(at(60_000))).toEqual(at(60_000))
  })
})

const FLEET_DDL = `
CREATE TABLE "cp_status_fleet_ingest_liveness" (
  "fleet_id" text NOT NULL,
  "role" text NOT NULL,
  "alive_at" timestamptz NOT NULL,
  "alive_since" timestamptz,
  PRIMARY KEY ("fleet_id", "role")
);
`

describe.skipIf(!available)('ingest liveness per fleet (real Postgres)', () => {
  // Runs after the suite above, so the shared table exists and holds a live
  // `web` row from the last stamp there (at 60 s).
  afterEach(async () => {
    const { clearFleetStateRefusal } = await import('../status.fleet-state')
    clearFleetStateRefusal('ingestLiveness')
  })

  it('refuses visibly while the fleet table is missing, and never reads the shared one', async () => {
    const { fleetStateRefusals } = await import('../status.fleet-state')
    const shared = createRegistryIngestLiveness(() => scoped!, null)
    await shared.stamp('web', at(100_000))
    expect(await shared.aliveSince(at(100_000))).not.toBeNull()

    const fleetA = createRegistryIngestLiveness(() => scoped!, 'fleet-a')
    await fleetA.stamp('web', at(130_000))
    // Read at 130 s, the shared row (stamped at 100 s) is alive: the fleet
    // store still answers not alive rather than reading it.
    expect(await shared.aliveSince(at(130_000))).not.toBeNull()
    expect(await fleetA.aliveSince(at(130_000))).toBeNull()
    expect(fleetStateRefusals()).toEqual(['ingestLiveness'])
    // The fleet stamp did not reach the shared row.
    const rows = await scoped!<{ role: string; alive_at: Date }[]>`
      select role, alive_at from cp_status_ingest_liveness`
    expect(rows).toEqual([{ role: 'web', alive_at: at(100_000) }])

    await scoped!.unsafe(FLEET_DDL)
    await fleetA.stamp('web', at(100_000))
    expect(await fleetA.aliveSince(at(100_000))).toEqual(at(100_000))
    expect(fleetStateRefusals()).toEqual([])
  })

  it('lets no fleet vouch for another, and leaves a process without a fleet id on the shared row', async () => {
    const fleetA = createRegistryIngestLiveness(() => scoped!, 'fleet-a')
    const fleetB = createRegistryIngestLiveness(() => scoped!, 'fleet-b')
    const shared = createRegistryIngestLiveness(() => scoped!, null)
    await scoped!`delete from cp_status_ingest_liveness`

    await fleetA.stamp('web', at(200_000))
    await fleetA.stamp('web', at(215_000))
    // Fleet A is alive; fleet B, which never stamped, is not.
    expect(await fleetA.aliveSince(at(220_000))).toEqual(at(200_000))
    expect(await fleetB.aliveSince(at(220_000))).toBeNull()
    // By default the store is this process's fleet's (QUACKBACK_FLEET_ID).
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      expect(await createRegistryIngestLiveness(() => scoped!).aliveSince(at(220_000))).toEqual(
        at(200_000)
      )
    } finally {
      vi.unstubAllEnvs()
    }
    // Nor does fleet A's stamp reach a process without a fleet id.
    expect(await shared.aliveSince(at(220_000))).toBeNull()

    // A shared stamp vouches for no fleet either.
    await shared.stamp('web', at(220_000))
    expect(await shared.aliveSince(at(220_000))).toEqual(at(220_000))
    expect(await fleetB.aliveSince(at(220_000))).toBeNull()

    // Each fleet's run is its own: B starts later, A keeps its start.
    await fleetB.stamp('web', at(230_000))
    expect(await fleetB.aliveSince(at(230_000))).toEqual(at(230_000))
    expect(await fleetA.aliveSince(at(230_000))).toEqual(at(200_000))
  })
})

describe.skipIf(!available)('the minute check for per-fleet uptime tables (real Postgres)', () => {
  afterEach(async () => {
    const { clearFleetStateRefusal } = await import('../status.fleet-state')
    clearFleetStateRefusal('ingestLiveness')
    clearFleetStateRefusal('breakers')
  })

  it('sets each refusal while its table is missing and clears it once the table exists', async () => {
    const { fleetStateRefusals } = await import('../status.fleet-state')
    const { checkFleetStateTables } = await import('../status.fleet-state-check')
    // The liveness table exists by now (suites above); the breaker table does not.
    await checkFleetStateTables('fleet-a', scoped!)
    expect(fleetStateRefusals()).toEqual(['breakers'])

    await scoped!.unsafe(`CREATE TABLE "cp_monitor_fleet_breakers" (
      "source_id" text NOT NULL, "fleet_id" text NOT NULL,
      "breaker_open_until" timestamptz, PRIMARY KEY ("source_id", "fleet_id"))`)
    await checkFleetStateTables('fleet-a', scoped!)
    expect(fleetStateRefusals()).toEqual([])

    await scoped!.unsafe('ALTER TABLE cp_status_fleet_ingest_liveness RENAME TO liveness_aside')
    try {
      await checkFleetStateTables('fleet-a', scoped!)
      expect(fleetStateRefusals()).toEqual(['ingestLiveness'])
    } finally {
      await scoped!.unsafe('ALTER TABLE liveness_aside RENAME TO cp_status_fleet_ingest_liveness')
    }
    await checkFleetStateTables('fleet-a', scoped!)
    expect(fleetStateRefusals()).toEqual([])
  })
})
